import { resolvedLive } from '../live/configured-adapter';
import { RelayLive } from '../fixtures/relay-live';
import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { effectiveConfig, profileText } from '@ovh/core';
import type {
  ClientLink,
  LiveEvent,
  AudioPacket,
  LiveConnect,
  RuntimeConfig,
  LiveCapabilities,
  ConversationSummarizer,
} from '@ovh/core/contracts';
import type { AttentionSignal } from '@ovh/core/contracts';
import { ConversationSummaryWorker } from '../../packages/server/src/ingress/conversation-summary';
import type { SummaryPricing } from '../../packages/server/src/ingress/conversation-summary';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import type { RelayOptions } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { harness } from './helpers';
import { virtualTime } from './time';

export const digest = { hash: (text: string) => createHash('sha256').update(text).digest('hex') };
export function fixture(
  profile: Partial<RuntimeConfig['profile']> & { maxSessionSeconds?: number } = {},
  attention?: AttentionSignal,
  capabilities?: LiveCapabilities,
  summaryModel?: ConversationSummarizer & SummaryPricing,
  workingSound?: RelayOptions['workingSound'],
) {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const session = store.resume('/test');
  const live = new RelayLive();
  if (capabilities) Object.defineProperty(live, 'capabilities', { value: capabilities });
  let emit!: (event: LiveEvent) => void;
  const subscribe = live.subscribe.bind(live);
  live.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  const inputs: LiveConnect[] = [];
  const connect = live.connect.bind(live);
  live.connect = (input) => {
    inputs.push(input);
    connect(input);
  };
  let tokens = 0;
  const { maxSessionSeconds, ...overrides } = profile;
  const configured = {
    ...effectiveConfig([], false).values.profile,
    ...overrides,
    live: { adapter: 'fake', ...overrides.live },
    strings: {
      ...effectiveConfig([], false).values.profile.strings,
      resume_gap: 'Gap {seconds} messages {messages}',
      resume_brief: 'Back {seconds} tasks {tasks} requests {requests}',
      ...profile.strings,
    },
  };
  const relay = new VoiceRelay({
    store,
    sessionId: session.id,
    live,
    lease: new LastClient(),
    profile: configured,
    resolved: {
      ...resolvedLive(configured),
      ...(maxSessionSeconds === undefined ? {} : { maxSessionSeconds }),
    },
    input: () => ({ instructions: profileText('test'), history: [], providerGen: 0 }),
    scheduler: time.scheduler,
    digest,
    token: () => `resume-${++tokens}`,
    ...(summaryModel
      ? {
          summary: new ConversationSummaryWorker({
            store,
            id: session.id,
            scheduler: time.scheduler,
            model: summaryModel,
            pricing: summaryModel,
            config: profile.summary ?? { adapter: 'fake' },
          }),
        }
      : {}),
    ...(attention ? { attention } : {}),
    ...(workingSound ? { workingSound } : {}),
  });
  const injected: { text: unknown; mode: string }[] = [];
  live.inject = (text, mode) => {
    injected.push({ text, mode });
  };
  const state = () => store.snapshot(session.id).session;
  function client(caller?: string) {
    const sent: (string | Uint8Array)[] = [];
    const value = {
      link: undefined as unknown as ClientLink,
      sent,
      closes: 0,
      blocked: false,
      controls: () =>
        sent
          .filter((data): data is string => typeof data === 'string')
          .map(
            (data) =>
              JSON.parse(data) as {
                type: string;
                resumeToken?: string;
                reason?: string;
                message?: string;
              },
          ),
    };
    value.link = {
      ...(caller ? { caller } : {}),
      send(data) {
        if (value.blocked) return false;
        sent.push(data);
        return true;
      },
      close() {
        value.closes++;
      },
    };
    relay.attach(value.link);
    return value;
  }
  const pcm = (position = 0): AudioPacket => ({
    header: {
      version: 1,
      clientGen: state().clientGen,
      providerGen: state().providerGen,
      playbackEpoch: state().playbackEpoch,
      segment: 0,
      position,
      sampleRate: 24000,
      samples: 2,
    },
    samples: new Int16Array([100, -100]),
  });
  return {
    store,
    live,
    relay,
    state,
    pcm,
    client,
    inputs,
    injected,
    time,
    emit(event: LiveEvent) {
      emit(event);
    },
    output(position = 0) {
      emit({
        type: 'audio',
        providerGen: state().providerGen,
        segment: 0,
        position,
        audio: 'ZACc/w==',
        attribution: 'unknown',
      });
    },
    hello(c: ReturnType<typeof client>, extra = {}) {
      relay.receive(c.link, JSON.stringify({ type: 'hello', version: 1, ...extra }));
    },
    done() {
      relay.close();
      expect(time.pending).toBe(0);
      store.close();
    },
  };
}
