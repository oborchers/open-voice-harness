import type {
  ConfigLayer,
  LiveSetupDefaults,
  RegisteredLiveAdapter,
  RuntimeConfig,
  SetupInput,
  SetupIssue,
  SetupResult,
} from '@ovh/core/contracts';
import { SetupFailure, type SetupControl } from '../ingress/setup';
import { LiveCatalogError, liveCatalogGet } from '../platform/provider';
import { createLayer, digest } from '../platform/runtime';
import { LinuxKeychainUnavailable, secretStore, type SecretOptions } from '../platform/secrets';
import { configuration, type LaunchOptions } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import type { LiveRegistry } from './live-registry';
import { dispatcherSecrets, liveSecrets } from './secrets';

type Loaded = ReturnType<typeof configuration>;
type Profile = RuntimeConfig['profile'];
type StoreName = SetupResult['store'];

export function setupSecretName(home: string, provider: string): string {
  return `${provider}.setup.${digest.hash(home)}`;
}

function starterProfile(
  input: { provider: string; name: string; defaults: LiveSetupDefaults },
  store: StoreName,
  model?: string,
): ConfigLayer {
  const { provider, name, defaults } = input;
  return {
    config_version: 1,
    profile: {
      language: defaults.language ?? 'en',
      prompt:
        defaults.prompt ??
        'Have a natural conversation. Answer the user directly, and stay quiet when no one is speaking.',
      secret_store: store,
      live: {
        adapter: provider,
        adapters: {
          [provider]: {
            ...(model ? { model } : {}),
            ...defaults.settings,
            secrets: { api_key: `secret:${name}` },
          },
        },
      },
      tools: { enabled: [], search_backend: 'disabled' },
      mcp_servers: [],
      summary: { adapter: 'none' },
    },
  };
}

async function liveIssue(
  profile: Profile,
  registry: LiveRegistry,
  secrets: SecretOptions,
  ports: RuntimePorts,
): Promise<SetupIssue | undefined> {
  if (!profile.live.adapter) return 'adapter_missing';
  let selection;
  try {
    selection = registry.resolveLive(profile);
  } catch {
    return 'invalid_live_configuration';
  }
  if (ports.live) return;
  const { descriptor, resolved } = selection;
  try {
    const slots = liveSecrets(profile, descriptor, secrets).entries;
    for (const { slot, required } of descriptor.secrets) {
      if (!required) continue;
      const bound = slots.get(`live.${descriptor.id}.${slot}`);
      if (!bound || !(await bound.open().get(bound.name))) return 'credential_missing';
    }
    if (resolved.needsDispatcher && !ports.dispatcherModel && profile.dispatcher?.api_key) {
      const bound = dispatcherSecrets(profile, secrets).entries.get('dispatcher.api_key');
      if (!bound || !(await bound.open().get(bound.name))) return 'credential_missing';
    }
  } catch {
    return 'credential_store_unavailable';
  }
}

type SetupCandidate = {
  starter: { provider: string; name: string; defaults: LiveSetupDefaults };
  model: string;
  list: NonNullable<RegisteredLiveAdapter['listModels']>;
};

async function validateKey(
  input: SetupInput,
  { starter, model, list }: SetupCandidate,
  get: RuntimePorts['liveModelGet'],
): Promise<void> {
  const signal = AbortSignal.timeout(8000);
  let models;
  try {
    models = await list({
      secret: () => () => input.key,
      get: (url, auth) => {
        signal.throwIfAborted();
        return get
          ? get(url, auth)
          : liveCatalogGet(url, auth, signal, starter.defaults.invalidKey);
      },
    });
  } catch (error) {
    if (error instanceof LiveCatalogError) {
      if (error.status === 401 || error.invalidKey)
        throw new SetupFailure('invalid_key', 422, 'The provider rejected the API key');
      if (error.status === 403)
        throw new SetupFailure(
          'model_list_forbidden',
          422,
          'The API key cannot list provider models',
        );
    }
    throw new SetupFailure('provider_unavailable', 502, 'The provider model list is unavailable');
  }
  if (!models.includes(model))
    throw new SetupFailure(
      'live_model_unavailable',
      422,
      'The provider did not list the configured Live model',
    );
}

interface SavedKey {
  store: StoreName;
  rollback?: () => Promise<void>;
}

async function persistKey(options: SecretOptions, name: string, key: string): Promise<SavedKey> {
  try {
    return await writeKey(secretStore('bun', options), { name, key, store: 'bun' });
  } catch (error) {
    if (!(error instanceof LinuxKeychainUnavailable)) throw error;
  }
  return writeKey(secretStore('file', options), { name, key, store: 'file' });
}

async function writeKey(
  target: ReturnType<typeof secretStore>,
  input: { name: string; key: string; store: StoreName },
): Promise<SavedKey> {
  const { name, key, store } = input;
  const existing = await target.get(name);
  if (existing === key) return { store };
  if (existing !== undefined)
    throw new SetupFailure(
      'key_already_saved',
      409,
      'A setup key already exists. Retry with the same key.',
    );
  await target.set(name, key);
  return { store, ...(target.remove ? { rollback: target.remove.bind(target, name) } : {}) };
}

async function profileSaveFailure(saved: SavedKey): Promise<SetupFailure> {
  if (saved.rollback) {
    try {
      await saved.rollback();
      return new SetupFailure(
        'profile_save_failed',
        500,
        'Profile creation failed. The new key was removed. Retry setup.',
      );
    } catch {
      // Preserve the key state in the response when its storage could not be rolled back.
    }
  }
  return new SetupFailure(
    'key_saved_profile_failed',
    500,
    'The key was saved. Profile creation failed. Retry with the same key.',
  );
}

interface SetupOptions {
  launch: LaunchOptions;
  home: string;
  registry: LiveRegistry;
  ports: RuntimePorts;
  profile(): Profile;
  prepare(loaded: Loaded): () => void;
  open(): boolean;
}

function setupCandidate(input: SetupInput, options: SetupOptions): SetupCandidate {
  const definition = options.registry.definitions.find(
    ({ descriptor }) => descriptor.id === input.provider,
  );
  if (!definition?.setup || !definition.listModels)
    throw new SetupFailure('unsupported_provider', 400, 'This Live adapter does not support setup');
  const name = setupSecretName(options.home, input.provider);
  const starter = { provider: input.provider, name, defaults: definition.setup };
  const candidate = configuration(options.launch, starterProfile(starter, 'bun'));
  options.prepare(candidate);
  const profile = candidate.config.values.profile;
  const { descriptor, resolved } = options.registry.resolveLive(profile);
  if (descriptor.id !== input.provider || !resolved.connection.model)
    throw new SetupFailure(
      'profile_conflict',
      409,
      'Existing settings override the setup provider',
    );
  return {
    starter,
    model: resolved.connection.model,
    list: definition.listModels.bind(definition),
  };
}

async function activateProfile(options: SetupOptions, secrets: SecretOptions): Promise<void> {
  const { launch, registry, ports } = options;
  try {
    const loaded = configuration(launch);
    const activate = options.prepare(loaded);
    if (
      (await liveIssue(loaded.config.values.profile, registry, secrets, ports)) ||
      !options.open()
    )
      throw new Error('Setup configuration is unavailable');
    activate();
  } catch {
    throw new SetupFailure(
      'profile_saved_restart_required',
      500,
      'The profile and key were saved. Restart the server to activate them.',
    );
  }
}

async function completeSetup(
  input: SetupInput,
  options: SetupOptions,
  secrets: SecretOptions,
  path: string,
): Promise<SetupResult> {
  const { launch, ports } = options;
  if (!configuration(launch).canCreateDefault)
    throw new SetupFailure(
      'profile_exists',
      409,
      'Setup requires an unconfigured default profile. Repair an existing profile through its configured credential reference.',
    );
  const candidate = setupCandidate(input, options);
  await validateKey(input, candidate, ports.liveModelGet);
  if (!options.open() || !configuration(launch).canCreateDefault)
    throw new SetupFailure('profile_conflict', 409, 'The setup target changed');
  const saved = await persistKey(secrets, candidate.starter.name, input.key).catch(
    (error: unknown) => {
      if (error instanceof SetupFailure) throw error;
      throw new SetupFailure('key_save_failed', 500, 'The API key could not be saved');
    },
  );
  const { store } = saved;
  try {
    if (!options.open()) throw new Error('Server is closing');
    createLayer(path, starterProfile(candidate.starter, store, candidate.model));
  } catch {
    throw await profileSaveFailure(saved);
  }
  await activateProfile(options, secrets);
  return {
    status: 'ready',
    store,
    ...(store === 'file'
      ? { warning: 'The Linux keychain is unavailable. The key is stored in a private file.' }
      : {}),
  };
}

export function setupControl(options: SetupOptions): SetupControl {
  const { registry, ports } = options;
  const secrets = { home: options.home, ...ports.secrets };
  const path = `${options.home}/profiles/default/profile.toml`;
  let writing = false;

  return {
    issue: () => liveIssue(options.profile(), registry, secrets, ports),
    async write(input) {
      if (writing) throw new SetupFailure('setup_in_progress', 409, 'Setup is already in progress');
      writing = true;
      try {
        return await completeSetup(input, options, secrets, path);
      } finally {
        writing = false;
      }
    },
  };
}
