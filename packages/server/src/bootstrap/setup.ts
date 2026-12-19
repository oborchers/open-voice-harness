import type {
  ConfigLayer,
  LiveSetupDefaults,
  RegisteredLiveAdapter,
  RuntimeConfig,
  SetupInput,
  SetupIssue,
  SetupResult,
} from '@ovh/core/contracts';
import { runtimeErrorClass } from '@ovh/core/contracts';
import { SetupFailure, type SetupControl } from '../ingress/setup';
import { createLayer, digest, environment } from '../platform/runtime';
import { LinuxKeychainUnavailable, secretStore, type SecretOptions } from '../platform/secrets';
import { configuration, type LaunchOptions } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import type { LiveRegistry } from './live-registry';
import { initialLiveModel } from './model-check';
import { dispatcherSecrets, liveSecrets, workspaceSecrets } from './secrets';
import { logRuntimeFailure } from '../platform/process-diagnostics';

type Loaded = ReturnType<typeof configuration>;
type Profile = RuntimeConfig['profile'];
type StoreName = SetupResult['store'];
type Starter = {
  provider: string;
  reference: string;
  defaults: LiveSetupDefaults;
  maxCostUsd?: number;
};

export function setupSecretName(home: string, provider: string): string {
  return `${provider}.setup.${digest.hash(home)}`;
}

function starterProfile(
  { provider, reference, defaults, maxCostUsd }: Starter,
  store: StoreName,
  model?: string,
): ConfigLayer {
  return {
    config_version: 1,
    profile: {
      ...(defaults.language ? { language: defaults.language } : {}),
      prompt:
        defaults.prompt ??
        'Have a natural conversation. Reply in the language the user speaks. Answer the user directly, and stay quiet when no one is speaking.',
      ...(store === 'env' ? {} : { secret_store: store }),
      live: {
        adapter: provider,
        adapters: {
          [provider]: {
            ...(model ? { model } : {}),
            ...defaults.settings,
            ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
            secrets: { api_key: reference },
          },
        },
      },
      tools: { enabled: ['skills_list', 'skill_load'], search_backend: 'disabled' },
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
  starter: Starter;
  credential: Credential;
  model: string;
  explicit: boolean;
  definition: RegisteredLiveAdapter;
};

interface SavedKey {
  store: StoreName;
  rollback?: () => Promise<void>;
}

async function persistKey(options: SecretOptions, credential: Credential): Promise<SavedKey> {
  if (credential.kind === 'env') return { store: 'env' };
  const { name, key } = credential;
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
  if (saved.store === 'env')
    return new SetupFailure('profile_save_failed', 500, 'Profile creation failed. Retry setup.');
  if (saved.rollback) {
    try {
      await saved.rollback();
      return new SetupFailure(
        'profile_save_failed',
        500,
        'Profile creation failed. The new key was removed. Retry setup.',
      );
    } catch (error) {
      logRuntimeFailure({
        category: 'internal',
        location: 'setup.rollback',
        errorClass: runtimeErrorClass(error),
      });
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

type Credential = { kind: 'secret' | 'env'; name: string; key: string };

function environmentVariable({ descriptor }: RegisteredLiveAdapter) {
  return descriptor.secrets.find(({ slot }) => slot === 'api_key')?.defaultEnv;
}

function setupProviders({ registry, launch }: SetupOptions): ReturnType<SetupControl['providers']> {
  if (!configuration(launch).canCreateDefault) return [];
  return registry.setupProviders.flatMap((definition) => {
    if (!definition.setup || !definition.listModels) return [];
    const { id, label } = definition.descriptor;
    const { keyUrl, costNote } = definition.setup;
    const variable = environmentVariable(definition);
    return [
      {
        id,
        label,
        keyUrl,
        costNote,
        ...(variable && environment(variable) ? { environmentVariable: variable } : {}),
      },
    ];
  });
}

function setupCredential(
  input: SetupInput,
  definition: RegisteredLiveAdapter,
  home: string,
): Credential {
  if ('key' in input)
    return { kind: 'secret', name: setupSecretName(home, input.provider), key: input.key };
  const name = environmentVariable(definition);
  const key = name && environment(name);
  if (!name || !key)
    throw new SetupFailure(
      'environment_key_missing',
      422,
      'The provider environment key is missing',
    );
  return { kind: 'env', name, key };
}

function setupCandidate(input: SetupInput, options: SetupOptions): SetupCandidate {
  const definition = options.registry.setupProviders.find(
    ({ descriptor }) => descriptor.id === input.provider,
  );
  if (!definition?.setup || !definition.listModels)
    throw new SetupFailure('unsupported_provider', 400, 'This Live adapter does not support setup');
  const credential = setupCredential(input, definition, options.home);
  const starter = {
    provider: input.provider,
    reference: `${credential.kind}:${credential.name}`,
    defaults: definition.setup,
    ...(input.maxCostUsd === undefined ? {} : { maxCostUsd: input.maxCostUsd }),
  };
  const candidate = configuration(
    options.launch,
    starterProfile(starter, credential.kind === 'env' ? 'env' : 'bun'),
  );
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
    credential,
    model: resolved.connection.model,
    explicit:
      typeof configuration(options.launch).config.values.profile.live.adapters?.[input.provider]
        ?.model === 'string',
    definition,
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
  const selected = await initialLiveModel(
    candidate.credential.key,
    candidate.definition,
    { model: candidate.model, explicit: candidate.explicit },
    ports.liveModelGet,
  );
  if (!options.open() || !configuration(launch).canCreateDefault)
    throw new SetupFailure('profile_conflict', 409, 'The setup target changed');
  const saved = await persistKey(secrets, candidate.credential).catch((error: unknown) => {
    if (error instanceof SetupFailure) throw error;
    throw new SetupFailure('key_save_failed', 500, 'The API key could not be saved');
  });
  const { store } = saved;
  try {
    if (!options.open()) throw new Error('Server is closing');
    createLayer(path, starterProfile(candidate.starter, store, selected.model));
  } catch {
    throw await profileSaveFailure(saved);
  }
  await activateProfile(options, secrets);
  const warning = [
    selected.warning,
    ...(store === 'file'
      ? ['The Linux keychain is unavailable. The key is stored in a private file.']
      : []),
  ]
    .filter(Boolean)
    .join(' ');
  return { status: 'ready', store, ...(warning ? { warning } : {}) };
}

export function setupControl(options: SetupOptions): SetupControl {
  const { registry, ports } = options;
  const secrets = workspaceSecrets(configuration(options.launch), ports.secrets);
  const path = `${options.home}/profiles/default/profile.toml`;
  let writing = false;

  return {
    issue: () => liveIssue(options.profile(), registry, secrets, ports),
    providers: () => setupProviders(options),
    preloadVoiceDetector: () =>
      registry.resolveLive(options.profile()).resolved.localDetector.implementation === 'silero',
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
