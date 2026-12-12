import type {
  LiveAdapterDefinition,
  LiveAdapterInput,
  LiveAdapterPorts,
  LiveCapabilities,
  LiveTransport,
  RegisteredLiveAdapter,
  ResolvedLive,
} from '@ovh/core/contracts';
import { fakeDescriptor, geminiDescriptor, gptDescriptor } from './adapter-descriptors';
import { FakeLive, fakeLiveCapabilities } from './fake-live';
import { listGeminiLiveModels, listGptLiveModels } from './model-catalogs';
import { GeminiLive, geminiLiveCapabilities } from './gemini-live';
import { GptLive, gptLiveCapabilities } from './gpt-live';
import { gptAuthorization, gptSocketOptions, gptStoredCloseGraceMs } from './gpt-transport';
import { gptWebRtcProvider } from './gpt-webrtc-provider';
import { forkUrl, recordingConfiguration } from './gpt-recording';
import { GptWebRtc, webRtcCapabilities, webRtcIdleTimeout } from './webrtc';

export function registerLiveAdapter<C>(
  definition: LiveAdapterDefinition<C>,
): RegisteredLiveAdapter {
  return {
    descriptor: definition.descriptor,
    ...(definition.listModels ? { listModels: definition.listModels.bind(definition) } : {}),
    select(raw) {
      const config = definition.validate(raw);
      const resolved = definition.resolve(config);
      const { maxSessionSeconds, maxCostUsd } = raw.settings ?? {};
      const { id, usage } = definition.descriptor;
      return {
        descriptor: definition.descriptor,
        resolved: {
          ...resolved,
          ...(typeof maxSessionSeconds === 'number' ? { maxSessionSeconds } : {}),
          ...(typeof maxCostUsd === 'number' ? { maxCostUsd } : {}),
          billing: {
            adapter: id,
            unit: usage.unit,
            ...(usage.pricing ? { priceVersion: usage.pricing.version } : {}),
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
  validate: (input) => input,
  resolve: (input) => ({
    ...resolveDetection(input, 'local'),
    transport: 'websocket',
    capabilities: fakeLiveCapabilities,
    offerTools: true,
    hostedTools: [],
    needsDispatcher: input.connection.delegation === 'client',
    summary: true,
  }),
  create: () => new FakeLive(),
};

type GptConfig = LiveAdapterInput & { transport: LiveTransport };

const gptDefinition: LiveAdapterDefinition<GptConfig> = {
  descriptor: gptDescriptor,
  listModels: listGptLiveModels,
  validate(input) {
    validateDetection(input, gptLiveCapabilities);
    const transport = input.transport ?? 'webrtc';
    if (transport !== 'websocket' && transport !== 'webrtc')
      throw new Error('Unknown audio transport');
    const { model, delegation, backendModel, gptOptions } = input.connection;
    if (!model) throw new Error('GPT-Live requires a model');
    if (delegation === 'decisions' && !gptOptions?.decisions)
      throw new Error('Decisions delegation requires gptOptions.decisions');
    if (delegation !== 'client' && delegation !== 'decisions' && !backendModel)
      throw new Error('Responses delegation requires responsesModel');
    if (transport === 'webrtc') webRtcIdleTimeout(input.idle);
    return { ...input, transport };
  },
  resolve(input) {
    const client = input.connection.delegation === 'client';
    const decisions = input.connection.delegation === 'decisions';
    return {
      ...resolveDetection(input, 'local'),
      transport: input.transport,
      capabilities: gptCapabilities(input),
      offerTools: !decisions,
      hostedTools: client || decisions ? [] : gptDescriptor.tools.hostedTools,
      needsDispatcher: client,
      canonicalTools: client || input.connection.gptOptions?.functionStrict !== true,
      ...(client && input.settings?.['clientReadOnly'] === true ? { readOnlyTools: true } : {}),
      ...(input.connection.gptOptions?.store === true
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
    ...(config.connection.delegation === 'client' ? { toolMode: 'client' } : {}),
    ...(config.connection.delegation === 'decisions' ? { toolMode: 'decisions' } : {}),
  };
}

function createGpt(config: GptConfig, ports: LiveAdapterPorts) {
  const authorization = gptAuthorization(ports.secret('api_key'));
  const socketOptions = {
    ...gptSocketOptions,
    authorization,
    ...(config.connection.gptOptions?.store === true
      ? { closeGraceMs: gptStoredCloseGraceMs }
      : {}),
  };
  if (config.transport === 'webrtc')
    return new GptWebRtc(
      ports.webRtc ?? gptWebRtcProvider(ports, authorization),
      ports.scheduler,
      ports.digest,
      250,
      {
        ...(config.contextLimit === undefined ? {} : { contextLimit: config.contextLimit }),
        ...(ports.dispatcher ? { client: ports.dispatcher } : {}),
        ...(config.settings?.['typedInput'] === 'text-model' ? { typedInput: 'text-model' } : {}),
        ...(config.connection.delegation === 'decisions' ? { toolMode: 'decisions' } : {}),
      },
    );
  return new GptLive(
    ports.socket(socketOptions),
    ports.scheduler,
    gptCapabilities(config),
    ports.dispatcher,
    (id) => ports.socket({ ...socketOptions, url: forkUrl(socketOptions.url, id) }),
  );
}

export const geminiSocketUrl =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const geminiDefinition: LiveAdapterDefinition<LiveAdapterInput> = {
  descriptor: geminiDescriptor,
  listModels: listGeminiLiveModels,
  validate(input) {
    validateDetection(input, geminiLiveCapabilities);
    if (input.transport !== 'websocket' || !input.hasPrompt || input.connection.delegation)
      throw new Error('Experimental Gemini requires websocket, a prompt and no delegation');
    return input;
  },
  resolve: (input) => ({
    ...resolveDetection(input, 'provider', 'low'),
    transport: 'websocket',
    capabilities: geminiLiveCapabilities,
    offerTools: true,
    hostedTools: [],
    needsDispatcher: false,
    summary: true,
  }),
  create: (_config, ports) =>
    new GeminiLive(
      ports.socket({
        url: geminiSocketUrl,
        authorization: { header: 'x-goog-api-key', secret: ports.secret('api_key') },
      }),
      ports.scheduler,
    ),
};

function validateDetection(input: LiveAdapterInput, capabilities: LiveCapabilities): void {
  const { interruptionSource, ...settings } = input.detection;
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
  source: ResolvedLive['interruptionSource'],
  defaultSensitivity?: 'low',
): Pick<ResolvedLive, 'interruptionSource' | 'localDetector' | 'detection' | 'connection'> {
  const interruptionSource = input.detection.interruptionSource ?? source;
  const sensitivity = input.detection.startSensitivity ?? defaultSensitivity;
  return {
    interruptionSource,
    connection: input.connection,
    localDetector: {
      ...(input.localDetector ?? { implementation: 'silero' }),
      ...(sensitivity ? { startThreshold: sensitivity === 'low' ? 0.8 : 0.65 } : {}),
    },
    detection: { ...input.detection, interruptionSource },
  };
}
