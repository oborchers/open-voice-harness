/**
 * How each provider is reached through the adapter that the product uses today. The only part of
 * the probe that knows a provider wire, so a changed transport changes this file alone.
 */
import { offlineSdpAnswer } from '@ovh/core/contracts';
import type {
  LiveAdapterPorts,
  LiveEvent,
  LiveSocketFactory,
  WebRtcProvider,
} from '@ovh/core/contracts';
import type { start } from '@ovh/server';
import { geminiProviderKeys, gptProviderEvents } from '../../../packages/live/src/provider-events';
import { liveHttp } from '../../../packages/server/src/platform/provider';
import { socketWebRtc } from '../../fixtures/rtc-provider';
import { gptSignaling } from '../transport';

export const providerIds = ['gpt-live', 'gemini-live'] as const;
export type ProviderId = (typeof providerIds)[number];
type Ports = NonNullable<Parameters<typeof start>[1]>;

export const probeProviders = {
  'gpt-live': {
    key: 'OPENAI_API_KEY',
    model: 'gpt-live-1.1',
    /**
     * Set aside per scored run and per offer run. Above what the time and call limits of a run
     * let it cost at list prices, with voice and the reasoning model behind it.
     */
    reserveUsd: 0.08,
    offerReserveUsd: 0.15,
    /** What `ovh setup` writes for this provider. */
    settings: { responsesModel: 'gpt-6-luna' },
  },
  'gemini-live': {
    key: 'GEMINI_API_KEY',
    model: 'gemini-live-1',
    reserveUsd: 0.08,
    offerReserveUsd: 0.15,
    settings: {
      voice: 'Kore',
      startSensitivity: 'low',
      endSensitivity: 'high',
      prefixPaddingMs: 100,
      silenceDurationMs: 300,
    },
  },
} as const;

/** Every tool name in a provider payload, whatever nests the declaration. */
export function collectToolNames(value: unknown, names: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  const entry = value as Record<string, unknown>;
  const declares = entry['type'] === 'function' || 'parameters' in entry;
  // A function call of the history names a tool without declaring it.
  if (declares && typeof entry['name'] === 'string') names.add(entry['name']);
  for (const child of Object.values(entry)) collectToolNames(child, names);
}

/** Receives the input tokens of each step or response that a provider reports. */
export type ReadInput = (tokens: number) => void;

/** The input of a finished response of GPT-Live's reasoning model. Its voice model reports none. */
function reasoningInput(data: string): number | undefined {
  const packet = JSON.parse(data) as {
    type?: string;
    event?: { type?: string; response?: { usage?: { input_tokens?: number } } };
  };
  if (packet.type !== gptProviderEvents.responseEvent) return;
  if (packet.event?.type !== gptProviderEvents.responseCompleted) return;
  return packet.event.response?.usage?.input_tokens;
}

function observed(
  factory: LiveSocketFactory,
  names: Set<string>,
  read?: ReadInput,
): LiveSocketFactory {
  return {
    open(events) {
      const socket = factory.open({
        open: () => events.open(),
        message(data) {
          const tokens = reasoningInput(data);
          if (tokens) read?.(tokens);
          events.message(data);
        },
        closed: (...args) => events.closed(...args),
        error: (...args) => events.error(...args),
      });
      return {
        send(data) {
          collectToolNames(JSON.parse(data) as unknown, names);
          return socket.send(data);
        },
        close: (...args) => socket.close(...args),
      };
    },
  };
}

function observedSessions(provider: WebRtcProvider, names: Set<string>): WebRtcProvider {
  const observedProvider: WebRtcProvider = {
    create(session, ...rest) {
      collectToolNames(session, names);
      return provider.create(session, ...rest);
    },
  };
  if (provider.fork) {
    const fork = provider.fork.bind(provider);
    observedProvider.fork = (source, session, ...rest) => {
      collectToolNames(session, names);
      return fork(source, session, ...rest);
    };
  }
  return observedProvider;
}

/** The browser connects no media for the default answer, so the replacement serves it as well. */
function answering(provider: WebRtcProvider, answer = offlineSdpAnswer): WebRtcProvider {
  return {
    create: async (...args) => ({ ...(await provider.create(...args)), answer }),
  };
}

/** Gemini declares its tools in the request that creates the interaction. */
function observedHttp(
  http: LiveAdapterPorts['http'],
  names: Set<string>,
): LiveAdapterPorts['http'] {
  return (request) => {
    collectToolNames(request.body, names);
    return http(request);
  };
}

/** Gemini reports the input of each step as usage of the call. */
export function collectInput(event: LiveEvent, read: ReadInput): void {
  if (event.type === 'usage' && event.inputTokens) read(event.inputTokens);
}

/** Gemini's later offer goes through the page, so it shows only as a command of the call. */
export function collectCommandNames(event: LiveEvent, names: Set<string>): void {
  if (event.type !== 'rtc.command' || event.data === undefined) return;
  const frame = JSON.parse(event.data) as { event_type?: string; tools?: unknown };
  if (frame.event_type === geminiProviderKeys.updateInteraction)
    collectToolNames(frame.tools, names);
}

/** The stand-in of a run. Gemini also needs its HTTP requests. */
export interface ReplacementPorts {
  sockets: LiveSocketFactory;
  http?: LiveAdapterPorts['http'];
  /** The SDP answer of a GPT-Live stand-in that sends audio. */
  answer?: string;
}

/**
 * The runtime ports of one run. `replacement` stands in for the provider, so nothing leaves the
 * machine and `secret` is never asked for.
 */
export function providerPorts(
  id: ProviderId,
  secret: () => string | undefined,
  names: Set<string>,
  replacement?: ReplacementPorts,
  onInput?: ReadInput,
): Ports {
  const { key } = probeProviders[id];
  const value = () => (replacement ? 'replacement-credential' : secret());
  const read = () => Promise.resolve(value() ?? '');
  const secrets: Ports['secrets'] = {
    registry: new Map([
      [
        'env',
        {
          get: (name: string) => Promise.resolve(name === key ? value() : undefined),
          set: () => Promise.reject(new Error('The probe stores no secret')),
        },
      ],
    ]),
  };
  if (id === 'gemini-live') {
    const http = observedHttp(replacement?.http ?? liveHttp, names);
    // The control socket only cancels an interaction, so it needs no observation.
    return { secrets, liveHttp: http, ...(replacement && { liveSockets: replacement.sockets }) };
  }
  if (replacement) {
    const socket = observed(replacement.sockets, names, onInput);
    const media = answering(socketWebRtc(socket), replacement.answer);
    return { secrets, webRtc: observedSessions(media, names) };
  }
  const signaling = gptSignaling(read, undefined, (factory) => observed(factory, names, onInput));
  return { secrets, webRtc: observedSessions(signaling, names) };
}
