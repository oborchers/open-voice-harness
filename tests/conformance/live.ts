import { offlineSdpAnswer } from '@ovh/core/contracts';
import { countAppendTokens } from '../../packages/live/src/gpt-injection';
import { expect } from 'bun:test';
import { effectiveConfig, externalEnvelope, profileText, readLiveUsage, taskText } from '@ovh/core';
import type {
  AdapterProfile,
  AudioPacket,
  ClientDispatcherPorts,
  LiveAdapterPorts,
  LiveTransport,
  LiveEvent,
  LiveConnect,
  LiveRecording,
  LiveSocketEvents,
  SlotResolver,
} from '@ovh/core/contracts';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { harness } from '../unit/helpers';
import { virtualTime } from '../unit/time';
import { VoiceLimits } from '../../packages/server/src/ingress/voice-limits';

type LivePeer = ReturnType<typeof livePeer>;
export type LiveProbe = (capability: string, verify: () => void | Promise<void>) => Promise<void>;
export type LiveCase = {
  settings: AdapterProfile;
  /** The provider's sign that the session is open, for adapters that do not report it alone. */
  ready(peer: LivePeer, fixture: LiveFixture): void;
  /** Traffic of a replaced session, for providers without a socket per session. */
  stale?(fixture: LiveFixture): void;
  /** Where the requests of this case went, when more than the first URL counts. */
  endpoint?(peer: LivePeer): string;
  acknowledge?(peer: LivePeer, part: Record<string, unknown>): void;
  observeInjection?(fixture: LiveFixture, position: number): void;
  exercise(fixture: LiveFixture, probe: LiveProbe): Promise<void>;
};

export function livePeer() {
  const time = virtualTime();
  const sockets: { events: LiveSocketEvents; closes: number }[] = [];
  const sent: string[] = [];
  const credentials: Promise<string>[] = [];
  const requests: { body: object; url: string }[] = [];
  const urls: string[] = [];
  let rejectFork = false;
  let recordingEnabled: boolean | undefined;
  const ports: Omit<LiveAdapterPorts, 'secret'> = {
    scheduler: time.scheduler,
    digest: { hash: (message) => message },
    socket({ authorization, url }) {
      urls.push(url);
      return {
        open(events) {
          const socket = { events, closes: 0 };
          sockets.push(socket);
          if (authorization) credentials.push(Promise.resolve(authorization.secret()));
          queueMicrotask(() => events.open());
          return {
            send(payload) {
              sent.push(payload);
              return true;
            },
            close() {
              socket.closes++;
            },
          };
        },
      };
    },
    http({ body, authorization, url }) {
      const fork = url.endsWith('/fork');
      requests.push({ body, url });
      if (authorization) credentials.push(Promise.resolve(authorization.secret()));
      if (url.startsWith('https://generativelanguage.googleapis.com/'))
        return Promise.resolve({
          status: 200,
          json: () =>
            Promise.resolve(
              url.endsWith(':webrtc') ? { answer_sdp: 'answer' } : { id: 'provider-interaction' },
            ),
        });
      return Promise.resolve({
        status: fork && rejectFork ? 404 : 201,
        json: () =>
          Promise.resolve({
            session: { id: fork ? 'provider-child' : 'provider-session', store: recordingEnabled },
            transport: { type: 'webrtc', sdp: 'answer' },
          }),
      });
    },
  };
  return {
    ...time,
    ports,
    sent,
    sockets,
    requests,
    urls,
    rejectFork() {
      rejectFork = true;
    },
    disableRecording() {
      recordingEnabled = false;
    },
    credentials,
    receive(event: object, index = sockets.length - 1) {
      sockets[index]!.events.message(JSON.stringify(event));
    },
  };
}

export function recordSlots(declared: readonly string[], resolve: SlotResolver) {
  const slots: string[] = [];
  const secret: SlotResolver = (slot) => {
    slots.push(slot);
    if (!declared.includes(slot)) throw new Error('Foreign slot: ' + slot);
    return resolve(slot);
  };
  return { secret, slots };
}

export function liveFixture(id: string, settings: LiveCase['settings']) {
  const profile = effectiveConfig([], false).values.profile;
  profile.prompt = 'Fixture prompt.';
  profile.live = { adapter: id, adapters: { [id]: settings } };
  profile.dispatcher = { adapter: 'openai-compatible', model: 'fixture' };
  const registry = liveRegistry();
  const selection = registry.resolveLive(profile);
  const { resolved } = selection;
  const peer = livePeer();
  const { store } = harness(undefined, peer.clock);
  const sessionId = store.create('/test').id;
  const envelope = (text: string) =>
    externalEnvelope(store, sessionId, {
      source: 'test',
      kind: 'result',
      id: 'large_context',
      time: peer.clock.now(),
      text,
    });
  const dispatcher: ClientDispatcherPorts = {
    model: {
      turn: (input) =>
        Promise.resolve({
          text: '',
          finish: input.exchanges.length ? 'stop' : 'tools',
          toolCalls: input.exchanges.length ? [] : [{ name: 'read', input: { path: 'example' } }],
        }),
    },
    instructions: profileText('Read the quoted context.'),
    task: taskText('Read the example.'),
    now: () => Date.parse(peer.clock.now()),
    validate: () => true,
    envelope,
    strings: { clarify: 'Which request?', progress: 'Checking.' },
  };
  const declared = selection.descriptor.secrets.map(({ slot }) => slot);
  const recorded = recordSlots(declared, (slot) => () => 'fixture:' + slot);
  const live = selection.create({
    ...peer.ports,
    secret: recorded.secret,
    ...(selection.resolved.needsDispatcher ? { dispatcher } : {}),
  });
  const events: LiveEvent[] = [];
  live.subscribe((event) => events.push(event));
  return {
    profile,
    registry,
    selection,
    peer,
    live,
    events,
    envelope,
    recorded,
    checkLimits() {
      for (const limit of [undefined, 0, 60]) {
        const { resolved: configured } = registry.resolveLive({
          ...profile,
          live: {
            adapter: id,
            adapters: {
              [id]: {
                ...settings,
                ...(limit === undefined ? {} : { maxSessionSeconds: limit, maxCostUsd: limit }),
              },
            },
          },
        });
        expect(configured.maxSessionSeconds).toBe(limit);
        expect(configured.maxCostUsd).toBe(limit);
        verifyLimits({ store, sessionId, scheduler: peer.scheduler, resolved: configured }, limit);
      }
    },
    connect(providerGen: number, recording?: LiveRecording, history: LiveConnect['history'] = []) {
      live.connect(
        {
          instructions: profileText(profile.prompt!),
          providerGen,
          history,
          ...selection.resolved.connection,
          ...selection.resolved.detection,
          ...(recording
            ? {
                options: {
                  ...selection.resolved.connection.options,
                  provider: { store: true },
                },
              }
            : {}),
          hostedTools: resolved.hostedTools.includes('web_search') ? [{ type: 'web_search' }] : [],
          ...(selection.resolved.offerTools
            ? {
                tools: [{ name: 'read', description: 'Read', parameters: { type: 'object' } }],
              }
            : {}),
        },
        recording,
      );
    },
    close() {
      live.close();
      registry.close();
      store.close();
    },
  };
}

export type LiveFixture = ReturnType<typeof liveFixture>;

export const sdpOffer =
  'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';

async function connectFixture(fixture: LiveFixture, scenario: LiveCase, providerGen: number) {
  fixture.connect(providerGen);
  if (fixture.live.negotiate) {
    const answer = fixture.selection.descriptor.id === 'fake' ? offlineSdpAnswer : 'answer';
    expect(await fixture.live.negotiate(sdpOffer)).toBe(answer);
    if (fixture.events.at(-1)?.type !== 'ready') scenario.ready(fixture.peer, fixture);
  } else {
    await Promise.resolve();
    scenario.ready(fixture.peer, fixture);
  }
  expect(fixture.events.at(-1)).toMatchObject({ type: 'ready', providerGen });
}

export const longMaterial = 'Stand prüfen: "Aufnahme" 🎤, C:\\Quelle, 日本語.\n'.repeat(125);
const packet: AudioPacket = {
  header: {
    version: 1,
    clientGen: 1,
    providerGen: 6,
    playbackEpoch: 0,
    segment: 0,
    position: 0,
    sampleRate: 24000,
    samples: 6,
  },
  samples: new Int16Array([0x1234, 0x1234, 0x1234, 0x1234, 0x1234, 0x1234]),
};

export async function conformLive(
  id: string,
  scenario: LiveCase,
): Promise<{ transport: LiveTransport; model?: string; capabilities: string[]; endpoint: string }> {
  const f = liveFixture(id, scenario.settings);
  const { descriptor, resolved } = f.selection;
  const capabilities: string[] = [];
  const probe: LiveProbe = async (capability, verify) => {
    await verify();
    capabilities.push(capability);
  };
  try {
    const repeated = f.registry.resolveLive(f.profile).resolved;
    expect({ ...repeated, recording: repeated.recording?.maxAgeMs }).toEqual({
      ...resolved,
      recording: resolved.recording?.maxAgeMs,
    });
    expect(() =>
      f.registry.resolveLive({
        ...f.profile,
        live: {
          adapter: id,
          adapters: { [id]: { ...scenario.settings, foreignSetting: true } },
        },
      }),
    ).toThrow('Invalid adapter setting: foreignSetting');
    expect(() =>
      f.registry.validateProfiles({
        ...f.profile,
        live: { adapter: id, adapters: { [id]: { secrets: { foreign_slot: 'secret:fixture' } } } },
      }),
    ).toThrow('Unknown secret slot');
    await connectFixture(f, scenario, 7);
    expect(f.live.sendAudio(packet)).toBe(false);
    expect(f.live.sendAudio({ ...packet, header: { ...packet.header, providerGen: 7 } })).toBe(
      resolved.transport === 'websocket',
    );
    const requiredSlots = descriptor.secrets
      .filter(({ required }) => required)
      .map(({ slot }) => slot);
    const credentials = await Promise.all(f.peer.credentials);
    for (const slot of requiredSlots) {
      expect(f.recorded.slots).toContain(slot);
      expect(credentials).toContain('fixture:' + slot);
    }
    const declaredCredentials = descriptor.secrets.map(({ slot }) => 'fixture:' + slot);
    expect(credentials.every((value) => declaredCredentials.includes(value))).toBe(true);
    await probe('context:' + descriptor.context.injection, () => verifyInjection(f, scenario));
    await scenario.exercise(f, probe);
    f.checkLimits();
    await probe('usage:' + (descriptor.usage.reporting ?? descriptor.usage.unit), () => {
      const usage = f.events.filter((event) => event.type === 'usage');
      expect(usage.length > 0).toBe(descriptor.usage.unit !== 'none');
      for (const event of usage) {
        expect(readLiveUsage(event)).toEqual(event);
        expect(event).toMatchObject({ providerGen: 7, reporting: descriptor.usage.reporting });
      }
    });
    const oldSocket = f.peer.sockets[0];
    await connectFixture(f, scenario, 8);
    const previousEvents = f.events.length;
    oldSocket?.events.message(
      JSON.stringify({ type: 'session.usage.updated', usage: { seconds: 99 } }),
    );
    oldSocket?.events.error();
    scenario.stale?.(f);
    expect(f.events).toHaveLength(previousEvents);
    expect(f.live.sendAudio({ ...packet, header: { ...packet.header, providerGen: 7 } })).toBe(
      false,
    );
    f.live.close();
    const eventCount = f.events.length;
    const sends = f.peer.sent.length;
    const closes = f.peer.sockets.map((socket) => socket.closes);
    f.live.close();
    expect(f.events).toHaveLength(eventCount);
    expect(f.peer.sent).toHaveLength(sends);
    expect(f.peer.sockets.map((socket) => socket.closes)).toEqual(closes);
    const url = f.peer.requests[0]?.url ?? f.peer.urls[0];
    const endpoint =
      scenario.endpoint?.(f.peer) ?? (url ? '`' + new URL(url).pathname + '`' : 'In-process');
    const { model } = resolved.connection;
    return { transport: resolved.transport, ...(model ? { model } : {}), capabilities, endpoint };
  } finally {
    f.close();
  }
}

function verifyInjection(f: LiveFixture, scenario: LiveCase): void {
  const envelope = f.envelope(longMaterial);
  const mode = f.selection.descriptor.context.injection;
  const acknowledgements = () => f.events.filter((event) => event.type === 'injectAck');
  if (mode === 'unsupported') {
    expect(() => f.live.inject(envelope, 'silent')).toThrow();
    expect(acknowledgements()).toEqual([]);
    return;
  }
  if (mode === 'acknowledged') {
    verifyAppend(f, scenario, 'silent', 'session.thinking.append');
    verifyAppend(f, scenario, 'spoken', 'session.commentary.append');
  } else {
    const position = f.peer.sent.length;
    f.live.inject(envelope, 'silent');
    if (!scenario.observeInjection) throw new Error('Missing unacknowledged context fixture');
    scenario.observeInjection(f, position);
    expect(acknowledgements()).toEqual([]);
  }
}

function verifyAppend(f: LiveFixture, scenario: LiveCase, mode: 'silent' | 'spoken', type: string) {
  const offset = f.peer.sent.length;
  const eventOffset = f.events.length;
  const envelope = f.envelope(longMaterial);
  f.live.inject(envelope, mode);
  const acknowledgements = () =>
    f.events.slice(eventOffset).filter((event) => event.type === 'injectAck');
  expect(acknowledgements()).toEqual([]);
  const frames = f.peer.sent.slice(offset);
  expect(frames.length).toBeGreaterThan(1);
  if (!scenario.acknowledge) throw new Error('Missing append acknowledgement fixture');
  const limit = f.selection.descriptor.context.appendTokens!;
  expect(limit).toBeGreaterThan(0);
  expect(f.selection.descriptor.context.windowTokens).toBeGreaterThan(limit);
  const payloads = frames.map((frame) => {
    const payload = JSON.parse(frame) as { content: string; event_id: string };
    expect(countAppendTokens(payload.content)).toBeLessThanOrEqual(limit);
    expect(payload).toMatchObject({ type, delegation_id: null });
    expect(typeof payload.event_id).toBe('string');
    return payload;
  });
  expect(
    payloads
      .map(({ content }) => {
        const { external } = JSON.parse(content) as { external: typeof envelope };
        expect(external).toEqual({ ...envelope, text: external.text });
        return external.text;
      })
      .join(''),
  ).toBe(envelope.text);
  const last = payloads.pop()!;
  for (const part of payloads.reverse()) {
    scenario.acknowledge(f.peer, part);
    scenario.acknowledge(f.peer, part);
  }
  expect(acknowledgements()).toEqual([]);
  scenario.acknowledge(f.peer, last);
  scenario.acknowledge(f.peer, last);
  expect(acknowledgements()).toEqual([
    { type: 'injectAck', providerGen: 7, id: envelope.id, mode },
  ]);
}

function verifyLimits(
  options: ConstructorParameters<typeof VoiceLimits>[0],
  limit: number | undefined,
): void {
  const { scheduler } = options;
  // A virtual scheduler records any deadline without opening a real timer.
  const scheduled: number[] = [];
  const limits = new VoiceLimits(
    {
      ...options,
      spend: { usd: 60 },
      scheduler: {
        ...scheduler,
        after(ms) {
          scheduled.push(ms);
          return () => {};
        },
      },
    },
    () => {},
  );
  expect(limits.remaining()).toBe(limit ? limit * 1000 : Infinity);
  expect(limits.available()).toBe(!limit);
  if (!limit) {
    limits.open(limits.remaining());
    expect(scheduled).toEqual([]);
  }
  limits.close();
}
