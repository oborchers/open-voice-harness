import { countAppendTokens } from '../../packages/live/src/gpt-injection';
import { expect } from 'bun:test';
import { effectiveConfig, externalEnvelope, profileText, readLiveUsage, taskText } from '@ovh/core';
import type {
  AdapterSettingValue,
  AudioPacket,
  ClientDispatcherPorts,
  LiveAdapterPorts,
  LiveEvent,
  LiveSocketEvents,
  SlotResolver,
} from '@ovh/core/contracts';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { harness } from '../unit/helpers';
import { virtualTime } from '../unit/time';

type LivePeer = ReturnType<typeof livePeer>;
export type LiveCase = {
  settings: Record<string, AdapterSettingValue>;
  ready(peer: LivePeer): void;
  acknowledge?(peer: LivePeer, part: Record<string, unknown>): void;
  observeInjection?(fixture: LiveFixture, position: number): void;
  exercise?(fixture: LiveFixture): void | Promise<void>;
};

export function livePeer() {
  const time = virtualTime();
  const sockets: { events: LiveSocketEvents; closes: number }[] = [];
  const sent: string[] = [];
  const credentials: Promise<string>[] = [];
  const requests: object[] = [];
  const ports: Omit<LiveAdapterPorts, 'secret'> = {
    scheduler: time.scheduler,
    digest: { hash: (message) => message },
    socket({ authorization }) {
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
    http({ body, authorization }) {
      requests.push(body);
      if (authorization) credentials.push(Promise.resolve(authorization.secret()));
      return Promise.resolve({
        status: 201,
        json: () =>
          Promise.resolve({
            session: { id: 'provider-session' },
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

function liveFixture(id: string, settings: LiveCase['settings']) {
  const profile = effectiveConfig([], false).values.profile;
  profile.prompt = 'Fixture prompt.';
  profile.live = { adapter: id, adapters: { [id]: settings } };
  profile.dispatcher = { adapter: 'openai-compatible', model: 'fixture' };
  const registry = liveRegistry();
  const selection = registry.resolveLive(profile);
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
      turn: () =>
        Promise.resolve({
          text: '',
          finish: 'tools',
          toolCalls: [{ name: 'read', input: { path: 'example' } }],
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
    connect(providerGen: number) {
      live.connect({
        instructions: profileText(profile.prompt!),
        providerGen,
        history: [],
        ...selection.resolved.connection,
        ...selection.resolved.detection,
        ...(selection.resolved.offerTools
          ? {
              tools: [{ name: 'read', description: 'Read', parameters: { type: 'object' } }],
            }
          : {}),
      });
    },
    close() {
      live.close();
      registry.close();
      store.close();
    },
  };
}

export type LiveFixture = ReturnType<typeof liveFixture>;

async function connectFixture(fixture: LiveFixture, scenario: LiveCase, providerGen: number) {
  fixture.connect(providerGen);
  if (fixture.live.negotiate) {
    const offer =
      'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
    expect(await fixture.live.negotiate(offer)).toBe('answer');
  } else {
    await Promise.resolve();
    scenario.ready(fixture.peer);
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
    samples: 2,
  },
  samples: new Int16Array(2),
};

export async function conformLive(id: string, scenario: LiveCase): Promise<void> {
  const f = liveFixture(id, scenario.settings);
  const { descriptor, resolved } = f.selection;
  try {
    expect(f.registry.resolveLive(f.profile).resolved).toEqual(resolved);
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
    verifyInjection(f, scenario);
    await scenario.exercise?.(f);
    const usage = f.events.filter((event) => event.type === 'usage');
    expect(usage.length > 0).toBe(descriptor.usage.unit !== 'none');
    for (const event of usage) {
      expect(readLiveUsage(event)).toEqual(event);
      expect(event).toMatchObject({ providerGen: 7, reporting: descriptor.usage.reporting });
    }
    const oldSocket = f.peer.sockets[0];
    await connectFixture(f, scenario, 8);
    const previousEvents = f.events.length;
    oldSocket?.events.message(
      JSON.stringify({ type: 'session.usage.updated', usage: { seconds: 99 } }),
    );
    oldSocket?.events.error();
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
  const position = f.peer.sent.length;
  f.live.inject(envelope, 'silent');
  expect(acknowledgements()).toEqual([]);
  if (mode === 'unacknowledged') {
    scenario.observeInjection?.(f, position);
    expect(acknowledgements()).toEqual([]);
    return;
  }
  const frames = f.peer.sent.slice(position);
  expect(frames.length).toBeGreaterThan(1);
  if (!scenario.acknowledge) throw new Error('Missing append acknowledgement fixture');
  const limit = f.selection.descriptor.context.appendTokens!;
  expect(limit).toBeGreaterThan(0);
  expect(f.selection.descriptor.context.windowTokens).toBeGreaterThan(limit);
  const payloads = frames.map((frame) => {
    const payload = JSON.parse(frame) as { content: string; event_id: string };
    expect(countAppendTokens(payload.content)).toBeLessThanOrEqual(limit);
    return payload;
  });
  expect(
    payloads
      .map(({ content }) => {
        const { external } = JSON.parse(content) as { external: typeof envelope };
        expect(external.id).toBe(envelope.id);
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
    { type: 'injectAck', providerGen: 7, id: envelope.id, mode: 'silent' },
  ]);
}
