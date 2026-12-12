import { gptAppendTokens } from './gpt-injection';
import type { LiveAdapterDescriptor } from '@ovh/core/contracts';
import { gptActiveUsdPerMinute, gptLiveCapabilities, gptPriceVersion } from './gpt-live';
import { geminiLiveCapabilities } from './gemini-live';
import { fakeLiveCapabilities } from './fake-live';
import { geminiPricing } from './gemini-usage';
import { webRtcStandbyUsdPerMinute } from './webrtc';

type Field = LiveAdapterDescriptor['settings'][number];
const sensitivityOptions = [
  { value: 'low', label: 'Low' },
  { value: 'high', label: 'High' },
] as const;
const pcm24 = { encoding: 'pcm16le', sampleRate: 24000, channels: 1 } as const;

type Option = NonNullable<Field['options']>[number];
type Choice = string | Option;
const websocket = { value: 'websocket', label: 'WebSocket' };
const webrtc = { value: 'webrtc', label: 'WebRTC' };
const local = { value: 'local', label: 'Local detector' };
const provider = { value: 'provider', label: 'Provider detection' };

function choice(
  key: string,
  label: string,
  values: readonly [Choice, ...Choice[]],
  defaultValue?: string,
  writable: Field['writable'] = 'browser',
): Field {
  const option = (value: Choice) => (typeof value === 'string' ? { value, label: value } : value);
  return {
    key,
    label,
    kind: 'choice',
    group: 'voice',
    writable,
    default: defaultValue ?? option(values[0]).value,
    options: [option(values[0]), ...values.slice(1).map(option)],
  };
}

const sessionTime: Field = {
  key: 'maxSessionSeconds',
  label: 'Call time limit',
  group: 'limits',
  kind: 'integer',
  writable: 'browser',
  description: 'Leave blank for unlimited call time.',
  unlimitedAtZero: true,
  minimum: 0,
  maximum: 2147483,
  unit: 'min',
  displayScale: 60,
};

const costLimit: Field = {
  key: 'maxCostUsd',
  label: 'Live cost limit',
  group: 'limits',
  description: 'Estimated total across calls. Resets on server restart. Blank means unlimited.',
  kind: 'number',
  writable: 'browser',
  unlimitedAtZero: true,
  minimum: 0,
  unit: 'USD',
};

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
  settings: [
    choice('transport', 'Transport', [websocket]),
    choice('delegation', 'Delegation', ['none', 'client'], 'none', 'profile'),
    sessionTime,
    costLimit,
  ],
  secrets: [],
  tools: { modes: ['none'], hostedTools: [] },
  // The fake adapter retains the complete envelope in memory.
  context: { injection: 'unacknowledged', appendTokens: Number.MAX_SAFE_INTEGER },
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
    choice('model', 'Live model', [{ value: 'gpt-live-1.1', label: 'GPT-Live 1.1' }]),
    choice('voice', 'Voice', [
      { value: 'nuri', label: 'Nuri' },
      { value: 'juni', label: 'Juni' },
      { value: 'flitz', label: 'Flitz' },
    ]),
    choice('transport', 'Transport', [webrtc, websocket]),
    { ...choice('interruptionSource', 'Interruption source', [local]), group: 'detection' },
    {
      ...choice('startSensitivity', 'Start sensitivity', sensitivityOptions, 'high'),
      group: 'detection',
    },
    sessionTime,
    costLimit,
    {
      key: 'contextLimit',
      label: 'Context limit',
      kind: 'integer',
      writable: 'profile',
      minimum: 1,
    },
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
  context: {
    injection: 'acknowledged',
    windowTokens: gptLiveCapabilities.contextLimit!,
    appendTokens: gptAppendTokens,
  },
  resume: 'unsupported',
  usage: {
    unit: 'seconds',
    reporting: 'cumulative',
    pricing: {
      version: gptPriceVersion,
      rates: {
        activeUsdPerMinute: gptActiveUsdPerMinute,
        standbyUsdPerMinute: webRtcStandbyUsdPerMinute,
      },
    },
  },
};

export const geminiDescriptor: LiveAdapterDescriptor & { id: 'gemini-live' } = {
  id: 'gemini-live',
  label: 'Gemini Live (experimental)',
  status: 'experimental',
  contractVersion: 1,
  configVersion: 1,
  protocolRevision: geminiLiveCapabilities.protocolRevision,
  transports: ['websocket'],
  audio: { input: { ...pcm24, sampleRate: 16000 }, output: pcm24, conversion: 'input-resample' },
  interruption: { sources: geminiLiveCapabilities.interruptionSources!, manualStop: 'unsupported' },
  settings: [
    choice('model', 'Live model', ['gemini-4-live']),
    choice('voice', 'Voice', ['Kore']),
    choice('transport', 'Transport', [websocket]),
    {
      ...choice('interruptionSource', 'Interruption source', [provider, local]),
      group: 'detection',
    },
    {
      ...choice('startSensitivity', 'Start sensitivity', sensitivityOptions, 'low'),
      group: 'detection',
    },
    sessionTime,
    costLimit,
    {
      ...choice('endSensitivity', 'End sensitivity', sensitivityOptions, 'high'),
      group: 'detection',
      visibleWhen: { key: 'interruptionSource', value: 'provider' },
    },
    duration('prefixPaddingMs', 'Prefix padding', 100),
    duration('silenceDurationMs', 'Silence duration', 300),
  ],
  secrets: [
    { slot: 'api_key', label: 'Gemini API key', required: true, defaultEnv: 'GEMINI_API_KEY' },
  ],
  tools: { modes: ['native'], hostedTools: [] },
  context: {
    injection: 'unacknowledged',
    windowTokens: geminiLiveCapabilities.contextLimit!,
    appendTokens: geminiLiveCapabilities.contextLimit!,
  },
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
    group: 'detection',
    visibleWhen: { key: 'interruptionSource', value: 'provider' },
  };
}
