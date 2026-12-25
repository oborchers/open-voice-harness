import { effectiveConfig, profileText } from '@ovh/core';
import type { ClientLink, LiveEvent, ProfileText, ExternalEnvelope } from '@ovh/core/contracts';
import type { InjectionMode, LiveAdapter } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { VoiceClient } from '../../apps/web/client/controller';
import type { ClientPorts, DeviceEvents } from '../../apps/web/client/ports';
import { createCall } from '../../apps/web/platform/call';
import { BrowserDevice } from '../../apps/web/platform/device';
import type { DeviceEnvironment } from '../../apps/web/platform/device';
import { MobileCall } from '../../apps/web/platform/mobile-call';
import { checkBrowserConnection, watchBrowserNetwork } from '../../apps/web/platform/network';
import type { CallState } from '../../apps/web/state/call';
import { resolvedLive } from '../live/configured-adapter';
import { webkitAudio, type WebKitAudio } from '../fixtures/webkit-audio';
import { harness } from './helpers';
import { virtualTime } from './time';

/** A provider that negotiates WebRTC, whose events the test can send. */
export class ScriptedLive extends FakeLive {
  readonly injected: { text: string; mode: InjectionMode }[] = [];
  private send: (event: LiveEvent) => void = () => {};
  private current = 0;
  constructor() {
    super('answer');
  }
  override subscribe(listener: (event: LiveEvent) => void): () => void {
    this.send = listener;
    return super.subscribe((event) => {
      this.current = event.providerGen;
      listener(event);
    });
  }
  override inject(envelope: ExternalEnvelope | ProfileText, mode: InjectionMode): void {
    super.inject(envelope, mode);
    this.injected.push({ text: typeof envelope === 'string' ? envelope : envelope.text, mode });
  }
  say(role: 'user' | 'assistant', text: string): void {
    this.send({ type: 'transcript', providerGen: this.current, role, text });
  }
}

/** A second provider is one more entry. */
export const providers: { name: string; live: () => ScriptedLive }[] = [
  { name: 'scripted WebRTC provider', live: () => new ScriptedLive() },
];

const digest = { hash: (value: string) => `digest:${value}` };

const settle = async () => {
  for (let turn = 0; turn < 200; turn++) await Promise.resolve();
};

interface World {
  time: ReturnType<typeof virtualTime>;
  scheduler: ReturnType<typeof virtualTime>['scheduler'];
  phone: WebKitAudio;
  /** How loud the model's voice arrives at the current peer. */
  voice: number;
}

interface Peer {
  change(state: RTCPeerConnectionState): void;
}

/** Peers connect as soon as they have the answer, and only the test breaks them. */
function peerFactory() {
  const peers: Peer[] = [];
  function makePeer() {
    let samples = 0;
    let track: MediaStreamTrack | undefined;
    const peer = {
      connectionState: 'new' as RTCPeerConnectionState,
      iceConnectionState: 'new' as RTCIceConnectionState,
      iceGatheringState: 'complete' as RTCIceGatheringState,
      localDescription: { type: 'offer', sdp: 'offer' },
      onicecandidate: null,
      oniceconnectionstatechange: null as (() => void) | null,
      onconnectionstatechange: null as (() => void) | null,
      onicegatheringstatechange: null,
      ontrack: null as ((event: object) => void) | null,
      addTrack(added: MediaStreamTrack) {
        track = added;
      },
      getSenders: () => [{ track, replaceTrack: () => Promise.resolve() }],
      createDataChannel() {},
      createOffer: () => Promise.resolve({ type: 'offer' as const, sdp: 'offer' }),
      setLocalDescription: () => Promise.resolve(),
      setRemoteDescription() {
        const remote = { kind: 'audio' } as MediaStreamTrack;
        const stream = { getAudioTracks: () => [remote] } as unknown as MediaStream;
        peer.ontrack?.({ track: remote, streams: [stream], receiver: {} });
        peer.iceConnectionState = 'connected';
        peer.oniceconnectionstatechange?.();
        peer.change('connected');
        return Promise.resolve();
      },
      change(state: RTCPeerConnectionState) {
        peer.connectionState = state;
        peer.onconnectionstatechange?.();
      },
      getStats() {
        samples += 4800;
        return Promise.resolve(
          new Map([
            [
              'audio',
              {
                id: 'audio',
                type: 'inbound-rtp',
                kind: 'audio',
                totalSamplesReceived: samples,
                jitterBufferEmittedCount: samples,
              },
            ],
          ]) as unknown as RTCStatsReport,
        );
      },
      close() {
        peer.connectionState = 'closed';
      },
    };
    peers.push(peer);
    return peer;
  }
  return { peers, peer: () => makePeer() as unknown as RTCPeerConnection };
}

/** The audio graph around the phone's context. It renders in step with the simulated clock. */
function audioContext(world: World): AudioContext {
  const node = () => ({
    connect() {},
    disconnect() {},
    gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} },
  });
  return Object.defineProperties(
    Object.assign(world.phone.context(), {
      sampleRate: 48000,
      baseLatency: 0.01,
      outputLatency: 0.02,
      destination: {},
      close: () => Promise.resolve(),
      audioWorklet: { addModule: () => Promise.resolve() },
      createGain: node,
      createMediaStreamSource: node,
      createMediaStreamDestination: () => ({ stream: {} }),
      decodeAudioData: () => Promise.resolve({ duration: 0.2 }),
      createBufferSource() {
        const source = {
          ...node(),
          buffer: null,
          loop: false,
          onended: null as (() => void) | null,
          start() {
            if (!source.loop) world.scheduler.after(200, () => source.onended?.());
          },
          stop() {
            source.onended?.();
          },
        };
        return source;
      },
    }),
    {
      currentTime: { get: () => world.scheduler.now() / 1000 },
    },
  ) as unknown as AudioContext;
}

/** What the phone plays, renders and captures for the call. */
interface Devices {
  elements: { paused: boolean }[];
  contexts: { state: AudioContextState }[];
  tracks: MediaStreamTrack[];
}

function deviceEnvironment(
  world: World,
  peer: () => RTCPeerConnection,
  devices: Devices,
): DeviceEnvironment {
  const element = () => world.phone.element() as unknown as HTMLAudioElement;
  /** The player worklet answers the position request that precedes every hello. */
  const port = {
    onmessage: null as ((message: { data: object }) => void) | null,
    postMessage(control: { type: string }) {
      if (control.type === 'position')
        queueMicrotask(() => port.onmessage?.({ data: { type: 'position' } }));
    },
  };
  return {
    context() {
      const context = audioContext(world);
      devices.contexts.push(context);
      return context;
    },
    async microphone() {
      const stream = await world.phone.mediaDevices.getUserMedia();
      devices.tracks = stream.getAudioTracks();
      return stream;
    },
    node: () => ({ port, connect() {}, disconnect() {} }) as unknown as AudioWorkletNode,
    element,
    model: () =>
      Promise.resolve({
        probability: () => Promise.resolve(0),
        reset() {},
        close: () => Promise.resolve(),
      }),
    asset: () => Promise.resolve(new ArrayBuffer(1)),
    scheduler: world.scheduler,
    rtc: {
      peer,
      audio() {
        const audio = element();
        devices.elements.push(audio);
        return audio;
      },
      meter: () => ({ rms: () => world.voice, close() {} }),
      stream: (track) => ({ getAudioTracks: () => [track] }) as unknown as MediaStream,
      scheduler: world.scheduler,
      now: () => world.scheduler.now(),
    },
  };
}

/** The relay behind a socket that the test can cut in either direction. */
function relayServer(world: World, live: LiveAdapter) {
  const { store } = harness(undefined, world.time.clock);
  const id = store.resume('/test').id;
  const defaults = effectiveConfig([], false).values.profile;
  const profile = { ...defaults, live: { adapter: 'fake', adapters: { fake: {} } } };
  let tokens = 0;
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live,
    lease: new LastClient(),
    profile,
    resolved: { ...resolvedLive(profile), transport: 'webrtc' },
    input: () => ({
      instructions: profileText('prompt'),
      history: [],
      providerGen: 0,
      model: 'fake',
      voice: 'fake',
      options: {},
    }),
    scheduler: world.scheduler,
    digest,
    token: () => `token-${++tokens}`,
  });
  return { relay, store };
}

function network(world: World, relay: VoiceRelay) {
  const view = Object.assign(new EventTarget(), {
    document: world.phone.document,
    navigator: { onLine: true },
  });
  const state = { lose: [] as string[], connections: 0, stalledChecks: false };
  let cut: () => void = () => {};
  const connect: ClientPorts['connect'] = (events) => {
    state.connections++;
    let open = view.navigator.onLine;
    const deliver = (work: () => void) => queueMicrotask(() => open && work());
    const server: ClientLink = {
      send(data) {
        if (typeof data !== 'string') return true;
        // A message that is lost takes the socket with it.
        if (state.lose[0] && data.includes(state.lose[0])) {
          state.lose.shift();
          queueMicrotask(() => cut());
          return true;
        }
        deliver(() => events.data(data));
        return true;
      },
      close: () => cut(),
    };
    const close = () => {
      if (!open) return;
      open = false;
      relay.detach(server);
      queueMicrotask(() => events.closed());
    };
    cut = close;
    deliver(() => {
      relay.attach(server);
      events.open();
    });
    return {
      send(data) {
        if (open) deliver(() => relay.receive(server, data));
        return true;
      },
      close() {
        if (!open) return;
        open = false;
        queueMicrotask(() => relay.detach(server));
      },
    };
  };
  function online(value: boolean): void {
    view.navigator.onLine = value;
    view.dispatchEvent(new Event(value ? 'online' : 'offline'));
  }
  return {
    state,
    connect,
    online,
    /** The server and the browser both see the socket end. */
    cut: () => cut(),
    watch: (changed: (online: boolean, stale?: boolean) => void) =>
      watchBrowserNetwork(changed, view as unknown as Window, () => world.scheduler.now()),
    check: () => {
      if (state.stalledChecks) return new Promise<boolean>(() => {});
      return checkBrowserConnection((() =>
        Promise.resolve(
          Response.json({ call: relay.describeCall('owner') ?? null }),
        )) as unknown as typeof fetch);
    },
  };
}

export function recoveryFixture(live = providers[0]!.live()) {
  const time = virtualTime();
  const scheduler = Object.assign(time.scheduler, { random: () => 1 });
  const phone = webkitAudio();
  const world: World = { time, scheduler, phone, voice: 0 };
  const { peers, peer } = peerFactory();
  const { relay, store } = relayServer(world, live);
  const net = network(world, relay);
  const devices: Devices = { elements: [], contexts: [], tracks: [] };
  const environment = deviceEnvironment(world, peer, devices);
  const view = Object.assign(new EventTarget(), {
    document: phone.document,
    navigator: {
      platform: 'iPhone',
      userAgent: 'iPhone',
      maxTouchPoints: 5,
      audioSession: phone.audioSession,
      mediaSession: phone.mediaSession,
    },
    MediaMetadata: class {},
  });
  const mobile = new MobileCall(
    view as unknown as Window & typeof globalThis,
    () => {},
    false,
    () => scheduler.now(),
  );
  /** Call sounds that started, each with what the phone did at that moment. */
  const sounds: { name: string; audible: boolean }[] = [];
  const states: CallState[] = [];
  const audible = () =>
    client.phase === 'active' &&
    phone.capture() === 'active' &&
    devices.elements.at(-1)?.paused === false &&
    devices.contexts.every((context) => context.state === 'running');
  let client!: VoiceClient;
  const call = createCall(
    (state) => states.push(state),
    (status, claim, effects) => {
      client = new VoiceClient({
        status,
        scheduler,
        connect: net.connect,
        networkEvents: net.watch,
        checkConnection: net.check,
        health: effects.health,
        output: effects.output,
        context: effects.context,
        device(events: DeviceEvents) {
          const device = new BrowserDevice(
            {
              ...events,
              browserDiagnostic(event) {
                if (event.kind === 'earcon' && event.outcome === 'started')
                  sounds.push({ name: event.name!, audible: audible() });
              },
            },
            environment,
            mobile.tapForCapture,
          );
          const prepare = device.prepare.bind(device);
          const select = claim();
          device.prepare = async () => {
            await prepare();
            await select();
          };
          return device;
        },
      });
      return client;
    },
    { mobile },
  );
  call.watch!();
  async function run(ms = 0): Promise<void> {
    await settle();
    for (let passed = 0; passed < ms; passed += 100) {
      time.advance(100);
      await settle();
    }
  }
  return {
    phone,
    live,
    net,
    sounds,
    run,
    get state() {
      return states.at(-1)!;
    },
    get peer() {
      return peers.at(-1)!;
    },
    get peers() {
      return peers.length;
    },
    speak(level: number) {
      world.voice = level;
    },
    async start() {
      phone.tap(() => call.start(() => Promise.resolve()));
      await run(3000);
    },
    mute(muted: boolean) {
      phone.tap(() => call.mute(muted));
    },
    /** What the caller has without touching the phone: OVH hears them and they hear OVH. */
    conversation() {
      return {
        phase: states.at(-1)!.phase,
        resumeButton: states.at(-1)!.audioInterrupted === true,
        microphone: phone.capture(),
        sending: devices.tracks.every((track) => track.enabled),
        hearing: devices.elements.at(-1)?.paused === false,
        provider: relay.callState.ready,
      };
    },
    async done() {
      call.finish();
      await run(2000);
      relay.close();
      store.close();
    },
  };
}
