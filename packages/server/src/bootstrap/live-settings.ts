import { earconSettings, applyEarcons } from './earcon-settings';
import { InputError } from '@ovh/core/contracts';
import type { EffectiveConfig, LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import { liveSettingsCatalog } from '@ovh/live';
import { parseLiveSettingsInput } from '@ovh/core';
import { digest, readLayer, writeLayer } from '../platform/runtime';

export function settingsPath(home: string, cwd: string, profile: string): string {
  return `${home}/state/settings/${digest.hash(JSON.stringify([cwd, profile]))}.toml`;
}
function selection(config: EffectiveConfig): LiveSettingsInput {
  const profile = config.values.profile;
  return {
    adapter: (profile.live?.adapter ?? profile.adapter) as NonNullable<
      LiveSettingsInput['adapter']
    >,
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.voice ? { voice: profile.voice } : {}),
    transport: profile.live?.transport === 'webrtc' ? 'webrtc' : 'websocket',
  };
}
export function liveSettings(config: EffectiveConfig, path: string, paths: Record<string, string>) {
  const base = structuredClone(config);
  const sounds = earconSettings(base, paths);
  const stored = readGroups(path);
  let overrides = savedGroup(
    'Live',
    stored.live,
    (value) => {
      const parsed = parseLiveSettingsInput(value);
      validateSelection(parsed, base);
      return parsed;
    },
    {},
  );
  let soundOverrides = savedGroup('sound', stored.earcons, sounds.validate, {});
  const apply = () => applySettings(base, config, overrides, soundOverrides);
  const get = (): LiveSettings => ({
    values: selection(config),
    defaults: selection(base),
    overrides: { ...overrides },
    origins: Object.fromEntries(
      ['adapter', 'model', 'voice', 'transport'].map((key) => [
        key,
        config.origins[
          key === 'adapter' && !config.values.profile.live ? 'profile.adapter' : originPath(key)
        ] ?? 'defaults',
      ]),
    ),
    catalog: structuredClone(
      liveSettingsCatalog.filter(
        (item) =>
          selectableAdapter(item.adapter, base) &&
          (item.adapter === 'fake' || voiceProfileReady(base.values.profile)),
      ),
    ),
    applies: 'next-call',
  });
  apply();
  return {
    get,
    earcons: {
      get: () => sounds.get(config, soundOverrides),
      set(value: import('@ovh/core/contracts').EarconSettingsInput) {
        sounds.validate(value);
        writeLayer(path, { live: overrides, earcons: value });
        soundOverrides = structuredClone(value);
        apply();
        return sounds.get(config, soundOverrides);
      },
    },
    set(value: LiveSettingsInput): LiveSettings {
      validateSelection(value, base);
      writeLayer(path, { live: value, earcons: soundOverrides });
      overrides = { ...value };
      apply();
      return get();
    },
  };
}
function originPath(key: string): string {
  return ['adapter', 'transport'].includes(key) ? `profile.live.${key}` : `profile.${key}`;
}
function voiceProfileReady(profile: EffectiveConfig['values']['profile']): boolean {
  return Boolean(
    profile.prompt &&
    (profile.live?.adapter === 'gemini-live' ||
      profile.live?.delegation === 'client' ||
      profile.dispatcher_model ||
      profile.backend_model),
  );
}
function validateSelection(value: LiveSettingsInput, base: EffectiveConfig): void {
  if (!Object.keys(value).length) return;
  const defaults = selection(base);
  const next = { ...defaults, ...value };
  const adapter = liveSettingsCatalog.find((item) => item.adapter === next.adapter);
  if (!adapter || !selectableAdapter(adapter.adapter, base))
    throw new InputError('Unsupported Live adapter');
  const switched = value.adapter !== undefined && value.adapter !== defaults.adapter;
  const changed = (key: keyof LiveSettingsInput) => value[key] !== undefined || switched;
  if (changed('transport') && !adapter.transports.includes(next.transport!))
    throw new InputError('Unsupported Live adapter or transport');
  if (adapter.adapter === 'fake') return;
  if (switched && !voiceProfileReady(base.values.profile))
    throw new InputError(
      'Configure the voice prompt and dispatcher in the profile before selecting GPT-Live',
    );
  if (changed('model') && !adapter.models.includes(next.model!))
    throw new InputError('Unsupported Live model');
  if (changed('voice') && !adapter.voices.includes(next.voice!))
    throw new InputError('Unsupported Live voice');
}
function readGroups(path: string): {
  [K in keyof import('@ovh/core/contracts').BrowserSettingsInput]?: unknown;
} {
  try {
    const value = (readLayer(path) ?? {}) as { [key: string]: unknown };
    if (Object.keys(value).some((key) => key !== 'live' && key !== 'earcons'))
      console.warn('Ignoring unknown saved browser settings fields.');
    return value;
  } catch {
    console.warn(
      'Ignoring saved browser settings: file could not be read or parsed. Using profile defaults.',
    );
    return {};
  }
}
function savedGroup<T>(name: string, value: unknown, parse: (value: unknown) => T, fallback: T): T {
  if (value === undefined) return fallback;
  try {
    return parse(value);
  } catch {
    console.warn(
      `Ignoring saved ${name} settings: invalid overrides. Using profile defaults for this group.`,
    );
    return fallback;
  }
}

function applySettings(
  base: EffectiveConfig,
  config: EffectiveConfig,
  overrides: LiveSettingsInput,
  soundOverrides: import('@ovh/core/contracts').EarconSettingsInput,
): void {
  const profile = structuredClone(base.values.profile);
  const origins = { ...base.origins };
  if (overrides.adapter) profile.live = { ...profile.live, adapter: overrides.adapter };
  if (overrides.transport)
    profile.live = {
      ...profile.live,
      adapter: profile.live?.adapter ?? profile.adapter,
      transport: overrides.transport,
    };
  if (overrides.model) profile.model = overrides.model;
  if (overrides.voice) profile.voice = overrides.voice;
  for (const key of Object.keys(overrides)) origins[originPath(key)] = 'browser-settings';
  applyEarcons(profile, origins, soundOverrides);
  config.values.profile = profile;
  config.origins = origins;
  config.selectedAdapter = {
    name: profile.live?.adapter ?? profile.adapter,
    origin: origins[profile.live ? 'profile.live.adapter' : 'profile.adapter']!,
  };
}

function selectableAdapter(adapter: string, base: EffectiveConfig): boolean {
  const gemini = base.values.profile.live?.adapter === 'gemini-live';
  return adapter === 'fake' || (gemini ? adapter === 'gemini-live' : adapter !== 'gemini-live');
}
