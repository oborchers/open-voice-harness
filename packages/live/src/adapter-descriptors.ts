import type { LiveAdapterDescriptor, LiveSettingsCatalog } from '@ovh/core/contracts';
import { gptActiveUsdPerMinute, gptLiveCapabilities } from './gpt-live';
import { geminiLiveCapabilities } from './gemini-live';
import { fakeLiveCapabilities } from './fake-live';
import { geminiPricing } from './gemini-budget';
import { webRtcStandbyUsdPerMinute } from './webrtc';

type Field = LiveAdapterDescriptor['settings'][number];
const sensitivityOptions = ['low', 'high'] as const;
const pcm24 = { encoding: 'pcm16le', sampleRate: 24000, channels: 1 } as const;

function choice(
  key: string,
  label: string,
  values: readonly [string, ...string[]],
  defaultValue = values[0],
  writable: Field['writable'] = 'browser',
): Field {
  const option = (value: string) => ({ value, label: value });
  return {
    key,
    label,
    kind: 'choice',
    writable,
    default: defaultValue,
    options: [option(values[0]), ...values.slice(1).map(option)],
  };
}

export const fakeDescriptor: LiveAdapterDescriptor & { id: 'fake' } = {
  id: 'fake',
  label: 'Offline test adapter',
  status: 'stable',
  contractVersion: 1,
  configVersion: 1,
  protocolRevision: fakeLiveCapabilities.protocolRevision,
  transports: ['websocket'],
  audio: { input: pcm24, output: pcm24, conversion: 'none' },
  interruption: { sources: [], manualStop: 'unsupported' },
  settings: [],
  secrets: [],
  tools: { modes: ['none'], hostedTools: [] },
  context: { injection: 'unacknowledged' },
  resume: 'unsupported',
  usage: { unit: 'none' },
};

export const gptDescriptor: LiveAdapterDescriptor & { id: 'gpt-live' } = {
  id: 'gpt-live',
  label: 'OpenAI GPT-Live',
  status: 'stable',
  contractVersion: 1,
  configVersion: 1,
  protocolRevision: gptLiveCapabilities.protocolRevision,
  transports: ['webrtc', 'websocket'],
  audio: { input: pcm24, output: pcm24, conversion: 'none' },
  interruption: { sources: gptLiveCapabilities.interruptionSources!, manualStop: 'unsupported' },
  settings: [
    choice('model', 'Model', ['gpt-live-1.1']),
    choice('voice', 'Voice', ['nuri', 'juni', 'flitz']),
    choice('transport', 'Transport', ['webrtc', 'websocket']),
    choice('interruptionSource', 'Interruption source', ['local']),
    choice('startSensitivity', 'Start sensitivity', sensitivityOptions, 'high'),
    choice('delegation', 'Delegation', ['responses', 'client'], 'responses', 'profile'),
    { key: 'responsesModel', label: 'Responses model', kind: 'string', writable: 'profile' },
    {
      key: 'confirmationTimeoutSeconds',
      label: 'Confirmation timeout',
      kind: 'integer',
      writable: 'profile',
      default: 60,
      minimum: 1,
      maximum: 3600,
      unit: 's',
      visibleWhen: { key: 'delegation', value: 'client' },
    },
  ],
  secrets: [
    { slot: 'api_key', label: 'OpenAI API key', required: true, defaultEnv: 'OPENAI_API_KEY' },
  ],
  tools: { modes: ['responses', 'client'], hostedTools: ['web_search'] },
  context: { injection: 'acknowledged', limitTokens: gptLiveCapabilities.contextLimit! },
  resume: 'unsupported',
  usage: {
    unit: 'seconds',
    reporting: 'cumulative',
    pricing: {
      version: '2026-12-11',
      rates: {
        activeUsdPerMinute: gptActiveUsdPerMinute,
        standbyUsdPerMinute: webRtcStandbyUsdPerMinute,
      },
    },
  },
};

export const geminiDescriptor: LiveAdapterDescriptor & { id: 'gemini-live' } = {
  id: 'gemini-live',
  label: 'Gemini Live (experimental, speech only)',
  status: 'experimental',
  contractVersion: 1,
  configVersion: 1,
  protocolRevision: geminiLiveCapabilities.protocolRevision,
  transports: ['websocket'],
  audio: { input: { ...pcm24, sampleRate: 16000 }, output: pcm24, conversion: 'input-resample' },
  interruption: { sources: geminiLiveCapabilities.interruptionSources!, manualStop: 'unsupported' },
  settings: [
    choice('model', 'Model', ['gemini-4-live']),
    choice('voice', 'Voice', ['Kore']),
    choice('transport', 'Transport', ['websocket']),
    choice('interruptionSource', 'Interruption source', ['provider', 'local']),
    choice('startSensitivity', 'Start sensitivity', sensitivityOptions, 'low'),
    {
      ...choice('endSensitivity', 'End sensitivity', sensitivityOptions, 'high'),
      visibleWhen: { key: 'interruptionSource', value: 'provider' },
    },
    duration('prefixPaddingMs', 'Prefix padding', 100),
    duration('silenceDurationMs', 'Silence duration', 300),
  ],
  secrets: [
    { slot: 'api_key', label: 'Gemini API key', required: true, defaultEnv: 'GEMINI_API_KEY' },
  ],
  tools: { modes: ['none'], hostedTools: [] },
  context: { injection: 'unsupported', limitTokens: geminiLiveCapabilities.contextLimit! },
  resume: 'unsupported',
  usage: { unit: 'tokens', reporting: 'delta', pricing: geminiPricing },
};

function duration(key: string, label: string, value: number): Field {
  return {
    key,
    label,
    kind: 'integer',
    writable: 'browser',
    default: value,
    minimum: 0,
    maximum: 2000,
    unit: 'ms',
    visibleWhen: { key: 'interruptionSource', value: 'provider' },
  };
}

function choices(descriptor: LiveAdapterDescriptor, key: string): string[] {
  return (
    descriptor.settings
      .find((field) => field.key === key)
      ?.options?.map((option) => option.value) ?? []
  );
}

function settingsEntry(
  descriptor: LiveAdapterDescriptor & { id: LiveSettingsCatalog['adapter'] },
  detectionSettings: NonNullable<LiveSettingsCatalog['detectionSettings']>,
): LiveSettingsCatalog {
  return {
    adapter: descriptor.id,
    label: descriptor.label,
    transports: descriptor.transports,
    models: choices(descriptor, 'model'),
    voices: choices(descriptor, 'voice'),
    interruptionSources: descriptor.interruption.sources,
    detectionSettings,
  };
}

/** The settings endpoint still serves its existing public shape. */
export const liveSettingsCatalog = [
  settingsEntry(geminiDescriptor, geminiLiveCapabilities.detectionSettings!),
  settingsEntry(gptDescriptor, gptLiveCapabilities.detectionSettings!),
  settingsEntry(fakeDescriptor, fakeLiveCapabilities.detectionSettings),
];
