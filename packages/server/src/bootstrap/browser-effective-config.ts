import type {
  BrowserEffectiveConfig,
  EarconSettings,
  EffectiveConfig,
  EffectiveSetting,
  LiveAdapterDescriptor,
  LiveDelegationSelection,
} from '@ovh/core/contracts';
import { adapterInput, profileValues } from './adapter-profile';
import type { LiveRegistry } from './live-registry';

type Section = BrowserEffectiveConfig['sections'][number];
type Setting = (label: string, value: EffectiveSetting['value'], path: string) => EffectiveSetting;

function source(origin: string | undefined): EffectiveSetting['source'] {
  if (origin === undefined) return 'defaults';
  if (origin.startsWith('profile:global:')) return 'profile';
  if (origin.startsWith('profile:project:')) return 'project-profile';
  if (origin.startsWith('unlock:')) return 'unlock';
  switch (origin) {
    case 'profile':
    case 'browser-settings':
    case 'command-line':
    case 'listener':
    case 'global':
    case 'project':
      return origin;
    default:
      return 'defaults';
  }
}

function publicValue(value: EffectiveSetting['value']): EffectiveSetting['value'] {
  if (typeof value !== 'string') return value;
  const privateLocation = /^(?:[/\\]|~[/\\]|[a-z]:[/\\]|file:|env:|secret:)/i;
  return privateLocation.test(value.trim()) ? 'Hidden' : value;
}

function adapterDisplayValue(
  field: LiveAdapterDescriptor['settings'][number],
  value: EffectiveSetting['value'],
): EffectiveSetting['value'] {
  if (typeof value === 'number') {
    if (value === 0 && field.unlimitedAtZero) return 'Unlimited';
    if (field.unit) return `${value / (field.displayScale ?? 1)} ${field.unit}`;
  }
  return field.options?.find((option) => option.value === value)?.label ?? value;
}

function reasoningSettings(
  descriptor: LiveAdapterDescriptor,
  selection: LiveDelegationSelection | undefined,
  values: ReturnType<typeof profileValues>,
  setting: Setting,
): EffectiveSetting[] {
  if (!selection) return [];
  const effort = descriptor.settings.find(
    (field) => field.applies === 'next-response' && field.optionsBy,
  );
  const model = descriptor.settings.find((field) => field.key === effort?.optionsBy?.key);
  if (!effort || !model) return [];
  const prefix = `profile.live.adapters.${descriptor.id}.`;
  const effortPath = Object.hasOwn(values, effort.key)
    ? effort.key
    : 'options.responses.reasoning.effort';
  const fallback = effort.optionsBy?.defaults ?? {};
  const providerEffort = Object.hasOwn(fallback, selection.model)
    ? fallback[selection.model]
    : undefined;
  const effortLabel = selection.reasoningEffort
    ? adapterDisplayValue(effort, selection.reasoningEffort)
    : providerEffort
      ? `${String(adapterDisplayValue(effort, providerEffort))} (provider default)`
      : 'Provider default';
  return [
    setting('Reasoning model', adapterDisplayValue(model, selection.model), prefix + model.key),
    setting('Reasoning effort', effortLabel, prefix + effortPath),
  ];
}

function credentialSource(
  descriptor: LiveAdapterDescriptor,
  profile: EffectiveConfig['values']['profile'],
  setting: Setting,
): EffectiveSetting[] {
  const declaration = descriptor.secrets.find(({ slot }) => slot === 'api_key');
  if (!declaration) return [];
  const label = 'Provider key source';
  const reference = profile.live.adapters?.[descriptor.id]?.secrets?.['api_key'];
  const path = `profile.live.adapters.${descriptor.id}.secrets.api_key`;
  const environment = reference
    ? reference.startsWith('env:') || profile.secret_store === 'env'
    : declaration.defaultEnv !== undefined;
  if (environment) return [{ label, value: 'Environment', source: 'environment' }];
  return reference ? [setting(label, 'Secret store', path)] : [];
}

function soundSection(sounds: EarconSettings): Section {
  const labels: Record<string, string> = {
    ready: 'Ready to speak',
    ended: 'Conversation ended',
    lost: 'Connection lost',
    restored: 'Connection restored',
    standby: 'Standby',
    wake: 'Wake',
  };
  return {
    title: 'Sounds',
    settings: [
      {
        label: 'Sound cues',
        value: sounds.values.enabled ?? true,
        source: source(sounds.origins['enabled']),
      },
      ...Object.entries(sounds.values.assets ?? {}).map(([name, choice]) => ({
        label: labels[name] ?? name,
        value: { stock: 'Built-in sound', profile: 'Profile sound', off: 'Off' }[choice],
        source: source(sounds.origins[name]),
      })),
    ],
  };
}

function runtimeSections(config: EffectiveConfig, setting: Setting): Section[] {
  const { profile, server, auth } = config.values;
  const tools: EffectiveSetting[] = [];
  if (profile.tools?.enabled)
    tools.push(
      setting('Explicit tool allowlist', profile.tools.enabled.length, 'profile.tools.enabled'),
    );
  if (profile.agent_jobs?.agents)
    tools.push(
      setting(
        'Agents allowed to receive work',
        profile.agent_jobs.agents.length,
        'profile.agent_jobs.agents',
      ),
    );
  return [
    ...(tools.length ? [{ title: 'Tools and agents', settings: tools }] : []),
    {
      title: 'Server',
      settings: [
        setting('Port', server.port || 'Automatic', 'server.port'),
        ...(server.api_scope
          ? [
              setting(
                'Local API listener',
                server.api_scope === 'local' ? 'Separate' : 'Shared',
                'server.api_scope',
              ),
            ]
          : []),
        ...(server.api_port !== undefined
          ? [setting('Local API port', server.api_port || 'Automatic', 'server.api_port')]
          : []),
        setting(
          'Authentication',
          { none: 'None', token: 'Token', oidc: 'OpenID Connect' }[auth.mode],
          'auth.mode',
        ),
      ],
    },
  ];
}

/** Browser operators see effective public data and source categories, with no paths or bindings. */
export function browserEffectiveConfig(
  config: EffectiveConfig,
  registry: LiveRegistry,
  sounds: EarconSettings,
): BrowserEffectiveConfig {
  const { profile } = config.values;
  const { descriptor, resolved } = registry.resolveLive(profile);
  const block = profile.live.adapters?.[descriptor.id];
  const { settings } = adapterInput(profile, descriptor, profileValues(block));
  const prefix = `profile.live.adapters.${descriptor.id}.`;
  const setting: Setting = (label, value, path) => ({
    label,
    value: publicValue(value),
    source: source(Object.hasOwn(config.origins, path) ? config.origins[path] : undefined),
  });
  const model = resolved.connection.model;
  const voice = {
    provider: setting('Provider', descriptor.label, 'profile.live.adapter'),
    ...(model === undefined ? {} : { model: setting('Model', model, prefix + 'model') }),
    transport: setting(
      'Transport',
      resolved.transport === 'webrtc' ? 'WebRTC' : 'WebSocket',
      prefix + 'transport',
    ),
  };
  const voiceSettings = descriptor.settings.flatMap((field) => {
    const { key, label, writable } = field;
    if (
      writable !== 'browser' ||
      key === 'model' ||
      key === 'transport' ||
      field.applies === 'next-response' ||
      !Object.hasOwn(settings, key)
    )
      return [];
    return [setting(label, adapterDisplayValue(field, settings[key]!), prefix + key)];
  });
  return {
    profile: config.values.default_profile,
    voice,
    sections: [
      {
        title: 'Voice',
        settings: [
          ...voiceSettings,
          ...reasoningSettings(descriptor, resolved.delegationSelection, settings, setting),
          ...credentialSource(descriptor, profile, setting),
        ],
      },
      soundSection(sounds),
      ...runtimeSections(config, setting),
    ],
  };
}
