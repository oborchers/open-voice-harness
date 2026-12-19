import { responsesSelection } from './responses-selection';
import { InputError } from '@ovh/core/contracts';
import { validateResponsesEffort } from './responses-models';
import { geminiInstructionLimit } from './instruction-budget';
import {
  detectionSettings,
  gptConnection,
  gptConnectionOptions,
  validateGptOptions,
  modelAndVoice,
  noOptions,
} from './adapter-settings';
import type {
  LiveAdapterDefinition,
  LiveAdapterInput,
  LiveAdapterPorts,
  LiveConnectionConfig,
  LiveDetection,
  LiveCapabilities,
  LiveConnect,
  LiveTransport,
  RegisteredLiveAdapter,
  ResolvedLive,
} from '@ovh/core/contracts';
import { fakeDescriptor, geminiDescriptor, gptDescriptor } from './adapter-descriptors';
import { FakeLive, fakeLiveCapabilities } from './fake-live';
import { geminiInvalidKey, listGeminiLiveModels, listGptLiveModels } from './model-catalogs';
import { GeminiLive, geminiLiveCapabilities } from './gemini-live';
import { GptLive, gptLiveCapabilities } from './gpt-live';
import { gptDelegationUpdateSupported, gptLiveModels, gptModelPrice } from './gpt-capabilities';
import { gptStartupSize } from './gpt-context';
import { observeDelegation } from './gpt-accounting';
import { gptAuthorization, gptSocketOptions, gptStoredCloseGraceMs } from './gpt-transport';
import { gptWebRtcProvider } from './gpt-webrtc-provider';
import { forkUrl, recordingConfiguration } from './gpt-recording';
import { GptWebRtc, webRtcCapabilities, webRtcIdleTimeout } from './webrtc';

export function liveStartupContextSize(adapter: string, input: LiveConnect, window?: number) {
  if (adapter === gptDescriptor.id && window !== undefined) return gptStartupSize(input, window);
}

export function registerLiveAdapter<C>(
  definition: LiveAdapterDefinition<C>,
): RegisteredLiveAdapter {
  return {
    descriptor: definition.descriptor,
    ...(definition.setup ? { setup: definition.setup } : {}),
    ...(definition.listModels ? { listModels: definition.listModels.bind(definition) } : {}),
    ...(definition.validateOptions
      ? { validateOptions: definition.validateOptions.bind(definition) }
      : {}),
    select(raw) {
      definition.validateOptions?.(raw.options);
      const config = definition.validate(raw);
      const resolved = definition.resolve(config);
      const { maxSessionSeconds, maxCostUsd } = raw.settings ?? {};
      const { id, usage, secrets, settings } = definition.descriptor;
      const modelPrice = id === 'gpt-live' ? gptModelPrice(resolved.connection.model) : undefined;
      const modelIsKnown =
        !!modelPrice ||
        resolved.connection.model === settings.find(({ key }) => key === 'model')?.default;
      const usageRate =
        modelPrice?.activeUsdPerMinute ?? usage.pricing?.rates['activeUsdPerMinute'];
      return {
        descriptor: definition.descriptor,
        resolved: {
          ...resolved,
          ...(typeof maxSessionSeconds === 'number' ? { maxSessionSeconds } : {}),
          ...(typeof maxCostUsd === 'number' ? { maxCostUsd } : {}),
          billing: {
            adapter: id,
            unit: usage.unit,
            credentialed: secrets.length > 0,
            usageEstimateKnown: modelIsKnown,
            ...(modelIsKnown && usageRate !== undefined ? { usageUsdPerMinute: usageRate } : {}),
            ...(modelIsKnown && usage.pricing
              ? {
                  priceVersion: modelPrice?.version ?? usage.pricing.version,
                  ...(usage.pricing.source
                    ? { priceSource: modelPrice?.source ?? usage.pricing.source }
                    : {}),
                }
              : {}),
            usdPerMinute:
              usage.unit === 'none' ? 0 : (usage.pricing?.rates['activeUsdPerMinute'] ?? null),
          },
        },
        create: (ports) => definition.create(config, ports),
      };
    },
    ...(definition.close ? { close: () => definition.close!() } : {}),
  };
}

export function liveAdapterDefinitions(): RegisteredLiveAdapter[] {
  return [
    registerLiveAdapter(fakeDefinition),
    registerLiveAdapter(gptDefinition),
    registerLiveAdapter(geminiDefinition),
  ];
}

const fakeDefinition: LiveAdapterDefinition<LiveAdapterInput> = {
  descriptor: fakeDescriptor,
  validateOptions: noOptions,
  validate: (input) => input,
  resolve: (input) => ({
    ...resolveDetection(input, detectionSettings(input), 'local'),
    connection: modelAndVoice(input),
    transport: 'websocket',
    capabilities: fakeLiveCapabilities,
    offerTools: true,
    hostedTools: [],
    needsDispatcher: input.settings['delegation'] === 'client',
    summary: true,
  }),
  create: () => new FakeLive(),
};

type GptConfig = LiveAdapterInput & {
  transport: LiveTransport;
  connection: LiveConnectionConfig;
  optionsResolved: ReturnType<typeof gptConnectionOptions>;
  detection: LiveDetection;
  contextLimit?: number;
};

const gptDefinition: LiveAdapterDefinition<GptConfig> = {
  descriptor: gptDescriptor,
  listModels: listGptLiveModels,
  setup: {
    keyUrl: 'https://platform.openai.com/api-keys',
    costNote: 'OpenAI bills for audio and text usage on your account.',
    settings: { responsesModel: 'gpt-6-luna' },
  },
  validateOptions: validateGptOptions,
  validate(input) {
    const detection = detectionSettings(input);
    validateDetection(detection, gptLiveCapabilities);
    const transport = input.settings['transport'] ?? 'webrtc';
    if (transport !== 'websocket' && transport !== 'webrtc')
      throw new Error('Unknown audio transport');
    const connection = gptConnection(input);
    const { model } = connection;
    const optionsResolved = gptConnectionOptions(connection.options);
    const { delegation, backendModel } = optionsResolved;
    if (!model) throw new Error('GPT-Live requires a model');
    const documented = gptLiveModels.find((row) => row.value === model);
    if (documented && !documented.transports.includes(transport))
      throw new InputError('This GPT-Live model does not support the selected transport');
    if (delegation !== 'client' && !backendModel)
      throw new InputError(
        'Set responsesModel in [profile.live.adapters.gpt-live] to use Responses delegation.',
      );
    const selection = responsesSelection(optionsResolved);
    if (selection) validateResponsesEffort(selection.model, selection.reasoningEffort);
    if (transport === 'webrtc') webRtcIdleTimeout(input.idle);
    const contextLimit = input.settings['contextLimit'];
    return {
      ...input,
      transport,
      connection,
      detection,
      optionsResolved,
      ...(typeof contextLimit === 'number' ? { contextLimit } : {}),
    };
  },
  resolve(input) {
    const client = input.optionsResolved.delegation === 'client';
    const delegationSelection = responsesSelection(input.optionsResolved);
    return {
      ...resolveDetection(input, input.detection, 'local'),
      connection: input.connection,
      ...(delegationSelection
        ? {
            delegationSelection,
            ...(gptDelegationUpdateSupported(input.connection.model, input.transport)
              ? { delegationUpdate: true }
              : {}),
            delegationCredentialSlot: 'api_key',
            textModel: {
              credentialSlot: 'api_key',
              sharesDelegation: true,
              config: {
                adapter: 'openai',
                api: 'responses',
                model: delegationSelection.model,
                ...(delegationSelection.reasoningEffort === undefined
                  ? {}
                  : { reasoning_effort: delegationSelection.reasoningEffort }),
              },
            },
          }
        : {}),
      transport: input.transport,
      capabilities: gptCapabilities(input),
      offerTools: true,
      hostedTools: client ? [] : gptDescriptor.tools.hostedTools,
      needsDispatcher: client,
      canonicalTools: client || input.optionsResolved.provider?.functionStrict !== true,
      ...(client && input.settings?.['clientReadOnly'] === true ? { readOnlyTools: true } : {}),
      ...(input.optionsResolved.provider?.store === true
        ? {
            recording: {
              maxAgeMs: 30 * 24 * 60 * 60 * 1000,
              configuration: (settings) => recordingConfiguration(input.transport, settings),
            },
          }
        : {}),
      summary: true,
    };
  },
  create: createGpt,
};

function gptCapabilities(config: GptConfig): LiveCapabilities {
  return {
    ...(config.transport === 'webrtc' ? webRtcCapabilities : gptLiveCapabilities),
    ...(config.contextLimit === undefined ? {} : { contextLimit: config.contextLimit }),
    ...(config.settings?.['typedInput'] === 'text-model' ? { typedInput: 'text-model' } : {}),
    ...(config.optionsResolved.delegation === 'client' ? { toolMode: 'client' } : {}),
  };
}

function createGpt(config: GptConfig, ports: LiveAdapterPorts) {
  const authorization = gptAuthorization(ports.secret('api_key'));
  const socketOptions = {
    ...gptSocketOptions,
    authorization,
    ...(config.optionsResolved.provider?.store === true
      ? { closeGraceMs: gptStoredCloseGraceMs }
      : {}),
  };
  const adapter =
    config.transport === 'webrtc'
      ? new GptWebRtc(
          ports.webRtc ?? gptWebRtcProvider(ports, authorization),
          ports.scheduler,
          ports.digest,
          250,
          {
            ...(config.contextLimit === undefined ? {} : { contextLimit: config.contextLimit }),
            ...(ports.dispatcher ? { client: ports.dispatcher } : {}),
            ...(config.settings?.['typedInput'] === 'text-model'
              ? { typedInput: 'text-model' }
              : {}),
          },
        )
      : new GptLive(
          ports.socket(socketOptions),
          ports.scheduler,
          gptCapabilities(config),
          ports.dispatcher,
          (id) => ports.socket({ ...socketOptions, url: forkUrl(socketOptions.url, id) }),
        );
  if (ports.delegatedUsage && config.optionsResolved.delegation !== 'client')
    adapter.delegatedUsage = observeDelegation(ports.delegatedUsage);
  if (ports.lateVoiceUsage) adapter.lateVoiceUsage = ports.lateVoiceUsage;
  return adapter;
}

export const geminiSocketUrl =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const geminiDefinition: LiveAdapterDefinition<LiveAdapterInput> = {
  descriptor: geminiDescriptor,
  listModels: listGeminiLiveModels,
  setup: {
    keyUrl: 'https://aistudio.google.com/api-keys',
    costNote: 'Usage charges depend on your Google AI Studio plan.',
    settings: {
      transport: 'websocket',
      voice: 'Kore',
      interruptionSource: 'provider',
      startSensitivity: 'low',
      endSensitivity: 'high',
      prefixPaddingMs: 100,
      silenceDurationMs: 300,
    },
    invalidKey: geminiInvalidKey,
  },
  validateOptions: noOptions,
  validate(input) {
    validateDetection(detectionSettings(input), geminiLiveCapabilities);
    if (input.settings['transport'] !== 'websocket')
      throw new InputError('Gemini Live uses WebSocket.');
    return input;
  },
  resolve(input) {
    const connection = modelAndVoice(input);
    const instructionLimit = geminiInstructionLimit(connection.model);
    return {
      ...resolveDetection(input, detectionSettings(input), 'provider', 'low'),
      connection,
      transport: 'websocket',
      capabilities: {
        ...geminiLiveCapabilities,
        ...(instructionLimit === undefined ? {} : { instructionLimit }),
      },
      offerTools: true,
      hostedTools: [],
      needsDispatcher: false,
      summary: true,
    };
  },
  create: (_config, ports) =>
    new GeminiLive(
      ports.socket({
        url: geminiSocketUrl,
        authorization: { header: 'x-goog-api-key', secret: ports.secret('api_key') },
      }),
      ports.scheduler,
    ),
};

function validateDetection(detection: LiveDetection, capabilities: LiveCapabilities): void {
  const { interruptionSource, ...settings } = detection;
  if (interruptionSource && !capabilities.interruptionSources?.includes(interruptionSource))
    throw new Error('Unsupported interruption source');
  if (
    Object.keys(settings).some(
      (key) => !capabilities.detectionSettings?.some((setting) => setting === key),
    )
  )
    throw new Error('Unsupported speech detection setting');
}

function resolveDetection(
  input: LiveAdapterInput,
  detection: LiveDetection,
  source: ResolvedLive['interruptionSource'],
  defaultSensitivity?: 'low',
): Pick<ResolvedLive, 'interruptionSource' | 'localDetector' | 'detection'> {
  const interruptionSource = detection.interruptionSource ?? source;
  const sensitivity =
    input.localDetector?.startThreshold !== undefined &&
    !Object.hasOwn(input.explicitSettings, 'startSensitivity')
      ? undefined
      : (detection.startSensitivity ?? defaultSensitivity);
  return {
    interruptionSource,
    localDetector: {
      ...(input.localDetector ?? { implementation: 'silero' }),
      ...(sensitivity ? { startThreshold: sensitivity === 'low' ? 0.8 : 0.65 } : {}),
    },
    detection: { ...detection, interruptionSource },
  };
}
