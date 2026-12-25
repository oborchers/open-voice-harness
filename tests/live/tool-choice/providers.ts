/**
 * How each provider is reached through the adapter that the product uses today. The only part of
 * the probe that knows a provider wire, so a changed transport changes this file alone.
 */
import { offlineSdpAnswer, type LiveSocketFactory, type WebRtcProvider } from '@ovh/core/contracts';
import type { start } from '@ovh/server';
import { socketWebRtc } from '../../fixtures/rtc-provider';
import { geminiSockets, gptSignaling } from '../transport';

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
      transport: 'websocket',
      voice: 'Kore',
      interruptionSource: 'provider',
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
  const declares =
    entry['type'] === 'function' || 'parameters' in entry || 'parametersJsonSchema' in entry;
  // A function call of the history names a tool without declaring it.
  if (declares && typeof entry['name'] === 'string') names.add(entry['name']);
  for (const child of Object.values(entry)) collectToolNames(child, names);
}

function observed(factory: LiveSocketFactory, names: Set<string>): LiveSocketFactory {
  return {
    open(events) {
      const socket = factory.open(events);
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

/** The browser connects no media for this answer, so the replacement serves it as well. */
function silent(provider: WebRtcProvider): WebRtcProvider {
  return {
    create: async (...args) => ({ ...(await provider.create(...args)), answer: offlineSdpAnswer }),
  };
}

/**
 * The runtime ports of one run. `replacement` stands in for the provider, so nothing leaves the
 * machine and `secret` is never asked for.
 */
export function providerPorts(
  id: ProviderId,
  secret: () => string | undefined,
  names: Set<string>,
  replacement?: LiveSocketFactory,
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
  if (replacement) {
    const socket = observed(replacement, names);
    return id === 'gemini-live'
      ? { secrets, liveSockets: socket }
      : { secrets, webRtc: observedSessions(silent(socketWebRtc(socket)), names) };
  }
  if (id === 'gemini-live') return { secrets, liveSockets: observed(geminiSockets(read), names) };
  const signaling = gptSignaling(read, undefined, (factory) => observed(factory, names));
  return { secrets, webRtc: observedSessions(signaling, names) };
}
