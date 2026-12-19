import { responsesEfforts, responsesModels } from './responses-models';
import { gptInstructionLimit } from './instruction-budget';
import { gptAppendTokens } from './gpt-injection';
import type { LiveAdapterDescriptor } from '@ovh/core/contracts';
import { gptLiveModels, gptLiveTransports } from './gpt-capabilities';
import { gptActiveUsdPerMinute, gptLiveCapabilities, gptPriceVersion } from './gpt-live';
import { geminiLiveCapabilities } from './gemini-live';
import { fakeLiveCapabilities } from './fake-live';
import { geminiPricing, pricedGeminiModel } from './gemini-usage';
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
const gptVoices = [
  'alloy',
  'ash',
  'ballad',
  'beacon',
  'bossa',
  'brise',
  'calandria',
  'cedar',
  'cinder',
  'compas',
  'coral',
  'delta',
  'destello',
  'echo',
  'flitz',
  'gleam',
  'halo',
  'harema',
  'hornero',
  'juni',
  'luciernaga',
  'marin',
  'meridian',
  'nira',
  'noeul',
  'nuri',
  'pearl',
  'quartz',
  'ripple',
  'sage',
  'shida',
  'shimmer',
  'sillage',
  'stone',
  'tempo',
  'verse',
  'vesper',
  'willow',
] as const;
const geminiVoices = [
  'Zephyr',
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Leda',
  'Orus',
  'Aoede',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
] as const;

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

function optionalChoice(key: string, label: string, values: readonly [Choice, ...Choice[]]): Field {
  const field = choice(key, label, values);
  delete field.default;
  return field;
}

function voiceChoice(voices: readonly [Choice, ...Choice[]], description: string): Field {
  const field = choice('voice', 'Voice', voices);
  delete field.default;
  return { ...field, customChoice: true, description };
}

const sessionTime: Field = {
  key: 'maxSessionSeconds',
  label: 'Voice time budget',
  group: 'limits',
  kind: 'integer',
  writable: 'browser',
  description:
    'Time connected to the voice provider during this call, including renewed connections. Leave blank for no voice time budget.',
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

const typedResponseSpoken: LiveAdapterDescriptor['settings'][number] = {
  key: 'typedResponseSpoken',
  label: 'Read text-model answers aloud',
  description:
    'Read answers from the separate text model during a call. Off keeps them in text and voice context only.',
  kind: 'boolean',
  writable: 'browser',
  default: false,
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
    typedResponseSpoken,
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

const responsesFields = {
  applies: 'next-response',
  visibleWhen: { key: 'delegation', value: 'responses' },
} as const;

const [firstResponsesModel, ...otherResponsesModels] = responsesModels;
const modelOption = ({ id, label }: (typeof responsesModels)[number]) => ({ value: id, label });
const [firstVoiceModel, ...otherVoiceModels] = gptLiveModels;
const voiceModelOption = ({ value, label }: (typeof gptLiveModels)[number]) => ({ value, label });

const responsesSettings: LiveAdapterDescriptor['settings'] = [
  {
    ...optionalChoice('responsesModel', 'Model', [
      modelOption(firstResponsesModel),
      ...otherResponsesModels.map(modelOption),
    ]),
    ...responsesFields,
    customChoice: true,
  },
  {
    ...optionalChoice('responsesEffort', 'Reasoning effort', [
      { value: 'provider-default', label: 'Provider default' },
      ...responsesEfforts.map((value) => ({
        value,
        label:
          { xhigh: 'Extra high', max: 'Maximum' }[value as string] ??
          value[0]!.toUpperCase() + value.slice(1),
      })),
    ]),
    ...responsesFields,
    optionsBy: {
      key: 'responsesModel',
      options: Object.fromEntries(responsesModels.map(({ id, efforts }) => [id, [...efforts]])),
      defaults: Object.fromEntries(
        responsesModels.flatMap((model) => (model.default ? [[model.id, model.default]] : [])),
      ),
    },
  },
];

export const gptDescriptor: LiveAdapterDescriptor & { id: 'gpt-live' } = {
  id: 'gpt-live',
  label: 'OpenAI GPT-Live',
  status: 'stable',
  contractVersion: 1,
  configVersion: 1,
  protocolRevision: gptLiveCapabilities.protocolRevision,
  transports: [...gptLiveTransports],
  audio: { input: pcm24, output: pcm24, conversion: 'bidirectional' },
  interruption: { sources: gptLiveCapabilities.interruptionSources!, manualStop: 'unsupported' },
  settings: [
    {
      ...choice('model', 'Live model', [
        voiceModelOption(firstVoiceModel),
        ...otherVoiceModels.map(voiceModelOption),
      ]),
      customChoice: true,
    },
    voiceChoice(
      gptVoices,
      'Choose a voice or enter a custom OpenAI voice ID starting with voice_.',
    ),
    choice('transport', 'Transport', [webrtc, websocket]),
    {
      ...choice('audioFormat', 'Provider audio format', [
        { value: 'default', label: 'Provider default' },
        { value: 'pcm24', label: 'PCM at 24 kHz' },
        { value: 'pcm16', label: 'PCM at 16 kHz' },
        { value: 'pcmu', label: 'G.711 μ-law' },
        { value: 'pcma', label: 'G.711 A-law' },
      ]),
      visibleWhen: { key: 'transport', value: 'websocket' },
    },
    {
      key: 'wakeThreshold',
      label: 'Speech wake threshold',
      kind: 'number',
      writable: 'browser',
      group: 'detection',
      minimum: 0,
      maximum: 1,
      description:
        'Set how much speech starts or wakes WebRTC inference. Blank uses provider defaults.',
      visibleWhen: { key: 'transport', value: 'webrtc' },
    },
    choice('typedInput', 'Typed messages during a call', [
      { value: 'live', label: 'GPT-Live' },
      { value: 'text-model', label: 'Separate text model' },
    ]),
    { ...choice('interruptionSource', 'Interruption source', [local]), group: 'detection' },
    {
      ...choice('startSensitivity', 'Local speech sensitivity', sensitivityOptions, 'high'),
      group: 'detection',
      description:
        'Controls how readily your device detects speech for local playback interruption.',
    },
    typedResponseSpoken,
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
    {
      key: 'clientReadOnly',
      label: 'Read-only client delegation',
      kind: 'boolean',
      writable: 'profile',
      description: 'Limit client delegation to tools classified as read-only.',
      visibleWhen: { key: 'delegation', value: 'client' },
    },
    ...responsesSettings,
    {
      key: 'confirmationTimeoutSeconds',
      label: 'Confirmation timeout',
      kind: 'integer',
      writable: 'profile',
      default: 0,
      minimum: 0,
      maximum: 3600,
      unit: 's',
      visibleWhen: { key: 'delegation', value: 'client' },
    },
  ],
  secrets: [
    { slot: 'api_key', label: 'OpenAI API key', required: true, defaultEnv: 'OPENAI_API_KEY' },
  ],
  tools: {
    modes: ['responses', 'client'],
    hostedTools: ['web_search', 'file_search', 'code_interpreter', 'image_generation'],
  },
  context: {
    injection: 'acknowledged',
    windowTokens: gptLiveCapabilities.contextLimit!,
    appendTokens: gptAppendTokens,
    instructionTokens: gptInstructionLimit,
  },
  resume: 'unsupported',
  fork: 'supported',
  usage: {
    unit: 'seconds',
    reporting: 'cumulative',
    pricing: {
      version: gptPriceVersion,
      source: 'OpenAI GPT-Live active-minute rate',
      rates: {
        activeUsdPerMinute: gptActiveUsdPerMinute,
        standbyUsdPerMinute: webRtcStandbyUsdPerMinute,
      },
    },
  },
};

export const geminiDescriptor: LiveAdapterDescriptor & { id: 'gemini-live' } = {
  id: 'gemini-live',
  label: 'Google Gemini Live',
  status: 'stable',
  contractVersion: 1,
  configVersion: 1,
  protocolRevision: geminiLiveCapabilities.protocolRevision,
  transports: ['websocket'],
  audio: { input: { ...pcm24, sampleRate: 16000 }, output: pcm24, conversion: 'input-resample' },
  interruption: { sources: geminiLiveCapabilities.interruptionSources!, manualStop: 'unsupported' },
  settings: [
    {
      ...choice('model', 'Live model', [pricedGeminiModel]),
      customChoice: true,
      description:
        'Gemini Live manages call reasoning. Calls need a Google API key with access to this model.',
    },
    {
      ...voiceChoice(
        geminiVoices,
        'Choose a voice listed by Google or leave it unset for the provider default.',
      ),
    },
    choice('transport', 'Transport', [websocket]),
    {
      ...choice('interruptionSource', 'Interruption source', [provider, local]),
      group: 'detection',
    },
    {
      ...optionalChoice('startSensitivity', 'Start sensitivity', sensitivityOptions),
      group: 'detection',
    },
    typedResponseSpoken,
    sessionTime,
    costLimit,
    {
      ...optionalChoice('endSensitivity', 'End sensitivity', sensitivityOptions),
      group: 'detection',
      visibleWhen: { key: 'interruptionSource', value: 'provider' },
    },
    duration('prefixPaddingMs', 'Prefix padding'),
    duration('silenceDurationMs', 'Silence duration'),
  ],
  secrets: [
    { slot: 'api_key', label: 'Gemini API key', required: true, defaultEnv: 'GEMINI_API_KEY' },
  ],
  tools: { modes: ['native'], hostedTools: [] },
  context: {
    injection: 'unacknowledged',
    windowTokens: geminiLiveCapabilities.contextLimit!,
    appendTokens: geminiLiveCapabilities.contextLimit!,
    compression: geminiLiveCapabilities.contextCompression!,
  },
  resume: geminiLiveCapabilities.resume!,
  usage: { unit: 'tokens', reporting: 'delta', pricing: geminiPricing },
};

function duration(key: string, label: string): Field {
  return {
    key,
    label,
    kind: 'integer',
    writable: 'browser',
    minimum: 0,
    maximum: 2000,
    unit: 'ms',
    group: 'detection',
    visibleWhen: { key: 'interruptionSource', value: 'provider' },
  };
}
