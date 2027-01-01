import { InputError } from '@ovh/core/contracts';
import { LiveInstructionsTooLong } from '../ingress/relay-output';
import { callerZone, localTime } from '../ingress/local-time';
import { instructionCore, planLiveInstructions, sourceSizes } from './live-instructions';
import { toolServices } from './tools';
import { openState } from './tokens';
import { voiceToolCatalog } from './voice';
import { agentToolCatalog } from '@ovh/agents';
import type { RegisteredLiveAdapter, RuntimeConfig } from '@ovh/core/contracts';
import { bindPolicy } from '../ingress/security';
import { SetupFailure } from '../ingress/setup';
import type { SecretSlot } from '../ingress/provider-credentials';
import { probePorts } from '../platform/listener';
import { runningServer } from '../platform/server-lock';
import { configuration, type LaunchOptions } from './configuration';
import { liveRegistry } from './live-registry';
import { configuredLiveSettings } from './live-settings';
import { providerReachable, validateLiveModel } from './model-check';
import { liveSecrets, workspaceSecrets } from './secrets';
import { textModelChecks } from './doctor-text-models';
import { loadSources } from './sources';
import { databaseCheck } from './doctor-database';

type Check = { status: 'OK' | 'FAIL' | 'WARN' | 'INFO'; message: string };

export async function doctor(options: LaunchOptions): Promise<Check[]> {
  const checks: Check[] = [
    {
      status: 'INFO',
      message:
        'Microphone. Open the OVH browser page, start the microphone test, and allow microphone access when prompted.',
    },
  ];
  try {
    const loaded = configuration(options);
    checks.unshift(databaseCheck(loaded.statePath));
    bindPolicy(loaded.config.values);
    const registry = liveRegistry();
    configuredLiveSettings(loaded, registry);
    const { profile, server } = loaded.config.values;
    const diagnostics = await Promise.all([
      liveChecks(profile, registry, workspaceSecrets(loaded)),
      portChecks(loaded.home, server),
    ]);
    const sources = loadSources(loaded, []).sources.diagnostics ?? [];
    return [
      ...diagnostics.flat(),
      ...[...loaded.warnings, ...sources].map((message): Check => ({ status: 'WARN', message })),
      ...instructionChecks(loaded, registry),
      ...checks,
    ];
  } catch (error) {
    // An input error names the setting to change, such as a retired one.
    const detail = error instanceof InputError ? ` ${error.message}` : '';
    return [
      {
        status: 'FAIL',
        message: `Configuration is invalid. Check config.toml and the selected profile, then rerun ovh doctor.${detail}`,
      },
      ...checks,
    ];
  }
}

function instructionChecks(
  loaded: ReturnType<typeof configuration>,
  registry: ReturnType<typeof liveRegistry>,
): Check[] {
  const { profile } = loaded.config.values;
  if (!profile.live.adapter) return [];
  let selection;
  try {
    selection = registry.resolveLive(profile);
  } catch {
    return []; // The provider configuration check reports invalid selections.
  }
  const { resolved } = selection;
  if (!resolved.capabilities.instructionLimit) return [];
  const input = instructionCore(
    loaded,
    localTime('This voice connection started', new Date().toISOString(), callerZone()),
  );
  try {
    const { instructions, catalog } = startupCatalog(loaded, resolved);
    const { deferredSources, delivery } = planLiveInstructions(
      input,
      instructions,
      resolved,
      catalog,
    );
    return deferredSources.length
      ? [
          {
            status: 'WARN',
            message: `Some Live instructions exceed the inline budget. ${delivery === 'append' ? 'The provider will receive them after startup.' : 'The model can read them on demand.'} ${sourceSizes(deferredSources, input.adapter)}`,
          },
        ]
      : [];
  } catch (error) {
    if (!(error instanceof LiveInstructionsTooLong)) throw error;
    return [{ status: 'FAIL', message: error.message }];
  }
}

/** Resolve the same local startup declarations without invoking tools or connecting to MCP. */
function startupCatalog(
  loaded: ReturnType<typeof configuration>,
  resolved: import('@ovh/core/contracts').ResolvedLive,
) {
  const { store } = openState(':memory:');
  try {
    const services = toolServices(store, store.resume(loaded.cwd).id, structuredClone(loaded));
    const bound = services.bind(services.createGate());
    try {
      for (const definition of agentToolCatalog({
        approvalMode: true,
        backchannel: true,
        updates: true,
        artifacts: true,
        calls: true,
        recall: true,
        workingFolder: Object.values(loaded.config.values.profile.agents ?? {}).some(
          ({ backend }) => backend === 'acp',
        ),
      }))
        bound.register(definition, () => Promise.reject(new Error('Doctor does not invoke tools')));
      const catalog = voiceToolCatalog({
        ...services.voiceTools,
        ...(resolved.canonicalTools
          ? { definitions: () => services.tools.modelDefinitions() }
          : {}),
        resolved,
      });
      return { instructions: services.voiceTools.instructions(), catalog };
    } finally {
      bound.close();
    }
  } finally {
    store.close();
  }
}

async function liveChecks(
  profile: RuntimeConfig['profile'],
  registry: ReturnType<typeof liveRegistry>,
  options: import('../platform/secrets').SecretOptions,
): Promise<Check[]> {
  if (!profile.live.adapter) {
    return [
      { status: 'FAIL', message: 'Configuration has no Live provider. Run ovh setup.' },
      {
        status: 'INFO',
        message: 'API key storage is not configured. Run ovh setup to save a key.',
      },
      await reachability(registry.setupProviders[0]!),
    ];
  }
  let selected;
  try {
    registry.validateProfiles(profile);
    selected = registry.resolveLive(profile);
  } catch {
    return [
      {
        status: 'FAIL',
        message: 'Live configuration is invalid. Check the provider settings in your profile.',
      },
    ];
  }
  const { descriptor, resolved } = selected;
  const checks: Check[] = [
    {
      status: 'OK',
      message: `Configuration selects ${descriptor.label}. Keep using this profile.`,
    },
  ];
  const definition = registry.definitions.find(
    ({ descriptor: entry }) => entry.id === descriptor.id,
  )!;
  const model = resolved.connection.model;
  if (!definition.listModels || !model)
    return [
      ...checks,
      {
        status: 'INFO',
        message:
          'This adapter has no Live model list. Select a hosted provider to verify an API key.',
      },
    ];
  const slot = liveSecrets(profile, descriptor, options).entries.get(
    `live.${descriptor.id}.api_key`,
  );
  const { check, key } = await checkStorage(slot);
  if (!key) return [...checks, check, await reachability(definition)];
  const live = await checkModel(definition, model, key);
  const text =
    live.status === 'OK' ? await textModelChecks(profile, selected, definition, key) : [];
  return [...checks, check, live, ...text];
}

const storeLabels: Record<string, string> = {
  bun: 'the keychain',
  file: 'a private file',
  env: 'the environment',
  op: 'the configured credential manager',
};

async function checkStorage(slot: SecretSlot | undefined): Promise<{ check: Check; key?: string }> {
  if (!slot)
    return {
      check: {
        status: 'FAIL',
        message:
          'The profile lacks an API key reference. Add one to the selected provider settings.',
      },
    };
  const store = storeLabels[slot.store] ?? 'the configured secret store';
  try {
    const key = await slot.open().get(slot.name);
    if (key)
      return {
        key,
        check: { status: 'OK', message: `API key found in ${store}. Manage the key there.` },
      };
    return {
      check: {
        status: 'FAIL',
        message: `API key missing from ${store}. Restore the credential referenced by your profile.`,
      },
    };
  } catch {
    return {
      check: {
        status: 'FAIL',
        message: `Could not read the API key from ${store}. Check store access and file permissions.`,
      },
    };
  }
}

async function reachability(definition: RegisteredLiveAdapter): Promise<Check> {
  const label = definition.descriptor.label;
  return (await providerReachable(definition))
    ? { status: 'OK', message: `${label} is reachable. Add a key to check Live model access.` }
    : {
        status: 'FAIL',
        message: `${label} could not be reached. Check the network and provider status.`,
      };
}

async function checkModel(
  definition: RegisteredLiveAdapter,
  model: string,
  key: string,
): Promise<Check> {
  try {
    await validateLiveModel(key, definition, model);
    return {
      status: 'OK',
      message: `${definition.descriptor.label} is reachable, accepted the API key, and listed the configured Live model. Start OVH to make a call.`,
    };
  } catch (error) {
    const code = error instanceof SetupFailure ? error.code : undefined;
    if (code === 'invalid_key')
      return {
        status: 'FAIL',
        message:
          'Provider is reachable and rejected the API key. Replace it in the configured store.',
      };
    if (code === 'model_list_forbidden')
      return {
        status: 'FAIL',
        message: 'Provider is reachable and denied model listing. Grant the key model-list access.',
      };
    if (code === 'live_model_unavailable')
      return {
        status: 'FAIL',
        message:
          definition.modelMetadata?.(model).unlistedMessage ??
          'Provider accepted the API key and did not list the configured Live model. Choose an available model in Live settings or the profile.',
      };
    return {
      status: 'FAIL',
      message: 'Could not load the provider model list. Check the network and provider status.',
    };
  }
}

async function portChecks(home: string, server: RuntimeConfig['server']): Promise<Check[]> {
  const targets = [{ label: 'Browser', host: server.host, port: server.port }];
  if (server.api_scope === 'local')
    targets.push({ label: 'Local API', host: '127.0.0.1', port: server.api_port ?? 0 });
  const owner = await runningServer(home, server);
  const published = [owner?.url, owner?.apiUrl];
  const candidates = targets.map((target, index) => {
    const url = published[index];
    const active = url && (!target.port || target.port === Number(new URL(url).port));
    return { ...target, pid: active ? owner?.pid : undefined };
  });
  const available = await probePorts(candidates.filter(({ pid }) => pid === undefined));
  return candidates.map(({ label, host, port, pid }) => {
    const address = port ? `${host} port ${port}` : `an automatic port on ${host}`;
    if (pid !== undefined)
      return {
        status: 'INFO',
        message: `${label}: OVH already running (PID ${pid}). Use this instance or stop it before starting another.`,
      };
    return available.shift()
      ? { status: 'OK', message: `${label} can bind to ${address}. Keep the current port setting.` }
      : {
          status: 'FAIL',
          message: `${label} cannot bind to ${address}. Stop the listener using it or select another host or port.`,
        };
  });
}
