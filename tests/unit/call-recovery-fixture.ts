import { effectiveConfig, profileText } from '@ovh/core';
import type { ClientLink, LiveEvent, ProfileText, ExternalEnvelope } from '@ovh/core/contracts';
import type { InjectionMode, LiveAdapter } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { ToolCalls } from '../../packages/core/src/tool-call';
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
import { sdpOffer } from '../conformance/live';
import { ScriptedGemini } from './call-recovery-gemini';
import { fakeDataChannel } from './rtc-fixture';
import { webkitAudio, type WebKitAudio } from '../fixtures/webkit-audio';
import { harness } from './helpers';
import { virtualTime } from './time';

/** A provider that negotiates WebRTC, whose events the test can send. */
class ScriptedLive extends FakeLive {
  readonly injected: {
    text: string;
    mode: InjectionMode;
    audible: boolean;
    /** Whether a provider that queued it may still send it. */
    admit: (() => boolean) | undefined;
  }[] = [];
  /** Whether the caller can hear and be heard at this moment. */
  audible: () => boolean = () => false;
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
  override inject(
    envelope: ExternalEnvelope | ProfileText,
    mode: InjectionMode,
    admit?: () => boolean,
  ): void {
    super.inject(envelope, mode);
    const text = typeof envelope === 'string' ? envelope : envelope.text;
    this.injected.push({ text, mode, audible: this.audible(), admit });
  }
  say(role: 'user' | 'assistant', text: string): void {
    this.send({ type: 'transcript', providerGen: this.current, role, text });
  }
  /** The provider lost the browser's media connection. */
  hangUp(): void {
    this.send({ type: 'closed', providerGen: this.current, reason: 'remote_hangup' });
  }
}

type RecoveryLive = LiveAdapter & Pick<ScriptedLive, 'injected' | 'audible' | 'say' | 'hangUp'>;

interface Provider {
  name: string;
  adapter: string;
  model: string;
  /** The browser's offer, which this provider has to accept. */
  offer: string;
  live(time: ReturnType<typeof virtualTime>): RecoveryLive;
}

/** A further provider is one more entry. */
export const providers: Provider[] = [
  {
    name: 'scripted WebRTC provider',
    adapter: 'fake',
    model: 'fake',
    offer: 'offer',
    live: () => new ScriptedLive(),
  },
  {
    name: 'Gemini Live',
    adapter: 'gemini-live',
    model: 'gemini-live-1',
    offer: sdpOffer,
    live: (time) => new ScriptedGemini(time),
  },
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
  /** Nothing arrives from the provider any more. */
  dead: boolean;
}

interface Peer {
  change(state: RTCPeerConnectionState): void;
  /** The microphone track that goes to the provider. */
  sent(): MediaStreamTrack | undefined;
  /** The provider's voice that arrives here. */
  heard: MediaStream | undefined;
}

/** Peers connect as soon as they have the answer, and only the test breaks them. */
function peerFactory(offer: string, media: { dead: boolean }) {
  const peers: Peer[] = [];
  function makePeer() {
    let samples = 0;
    let bytes = 0;
    let track: MediaStreamTrack | undefined;
    const peer = {
      sent: () => track,
      heard: undefined as MediaStream | undefined,
      connectionState: 'new' as RTCPeerConnectionState,
      iceConnectionState: 'new' as RTCIceConnectionState,
      iceGatheringState: 'complete' as RTCIceGatheringState,
      localDescription: { type: 'offer', sdp: offer },
      onicecandidate: null,
      oniceconnectionstatechange: null as (() => void) | null,
      onconnectionstatechange: null as (() => void) | null,
      onicegatheringstatechange: null,
      ontrack: null as ((event: object) => void) | null,
      addTrack(added: MediaStreamTrack) {
        track = added;
      },
      getSenders: () => [
        {
          track,
          replaceTrack(next: MediaStreamTrack) {
            track = next;
            return Promise.resolve();
          },
        },
      ],
      createDataChannel: () => fakeDataChannel(),
      createOffer: () => Promise.resolve({ type: 'offer' as const, sdp: offer }),
      setLocalDescription: () => Promise.resolve(),
      setRemoteDescription() {
        const remote = { kind: 'audio' } as MediaStreamTrack;
        const stream = { getAudioTracks: () => [remote] } as unknown as MediaStream;
        peer.heard = stream;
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
        if (!media.dead) bytes += 400;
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
                bytesReceived: bytes,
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

/** The audio graph around the phone's context. Its clock advances only while it renders. */
function audioContext(world: World): AudioContext & { render(ms: number): void } {
  let rendered = 0;
  const node = () => ({
    connect() {},
    disconnect() {},
    gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} },
  });
  const context = world.phone.context();
  return Object.defineProperties(
    Object.assign(context, {
      render(ms: number) {
        if (context.state === 'running') rendered += ms / 1000;
      },
      sampleRate: 48000,
      baseLatency: 0.01,
      outputLatency: 0.02,
      destination: {},
      close: () => Promise.resolve(),
      audioWorklet: { addModule: () => Promise.resolve() },
      createGain: node,
      createMediaStreamSource: node,
      createMediaStreamDestination: () => ({ stream: { getTracks: () => [] } }),
      createOscillator: () => ({ connect: <T>(next: T) => next, start() {}, stop() {} }),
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
      currentTime: { get: () => rendered },
    },
  ) as unknown as AudioContext & { render(ms: number): void };
}

/** What the phone plays, renders and captures for the call. */
interface Devices {
  elements: HTMLAudioElement[];
  contexts: { state: AudioContextState; render(ms: number): void }[];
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
    microphone: () => world.phone.mediaDevices.getUserMedia(),
    node: () => ({ port, connect() {}, disconnect() {} }) as unknown as AudioWorkletNode,
    element,
    page: () => world.phone.document,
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
      hidden: () => world.phone.document.hidden,
    },
  };
}

/** The relay behind a socket that the test can cut in either direction. */
function relayServer(world: World, live: LiveAdapter, { adapter, model }: Provider) {
  const { store, ids } = harness(undefined, world.time.clock);
  /** A notice that waits to be spoken, once a test puts it there. */
  const notices = { count: 0, arrived: (_priority: 'pause') => {} };
  const attention = {
    snapshot: () => ({ count: notices.count, summary: 'A notice is waiting' }),
    subscribe(listener: (priority: 'pause') => void) {
      notices.arrived = listener;
      return () => {};
    },
    ready() {},
  };
  const id = store.resume('/test').id;
  const defaults = effectiveConfig([], false).values.profile;
  const profile = { ...defaults, live: { adapter, adapters: { [adapter]: {} } } };
  let tokens = 0;
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live,
    lease: new LastClient(),
    profile,
    resolved: resolvedLive(profile),
    input: () => ({
      instructions: profileText('prompt'),
      history: [],
      providerGen: 0,
      model,
      voice: 'fake',
      // Gemini takes no connection options.
      ...(adapter === 'fake' ? { options: {} } : {}),
    }),
    scheduler: world.scheduler,
    digest,
    token: () => `token-${++tokens}`,
    attention,
  });
  /** A tool call of this conversation that has not finished. */
  function runTool(name: string): void {
    const journal = new ToolCalls(store, id, ids);
    const { call } = journal.prepare({
      scope: 'live:fake',
      providerCallId: name,
      providerGen: store.session(id).providerGen,
      name,
      input: {},
    });
    store.putRecord({ ...call, state: 'running' });
  }
  function notify(): void {
    notices.count = 1;
    notices.arrived('pause');
  }
  return { relay, store, runTool, notify };
}

function network(world: World, relay: VoiceRelay) {
  const view = Object.assign(new EventTarget(), {
    document: world.phone.document,
    navigator: { onLine: true },
  });
  const state = { lose: [] as string[], connections: 0, stalledChecks: false, dead: 0 };
  let cut: () => void = () => {};
  const connect: ClientPorts['connect'] = (events) => {
    const connection = ++state.connections;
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
        if (connection !== state.dead) deliver(() => events.data(data));
        return true;
      },
      // A socket delivers what was sent before it closes, so the close waits its turn.
      close: () => queueMicrotask(() => close()),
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
    /** The current socket delivers nothing any more, and nobody answers a check. */
    die() {
      state.stalledChecks = true;
      state.dead = state.connections;
    },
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

export function recoveryFixture(provider = providers[0]!) {
  const time = virtualTime();
  const live = provider.live(time);
  const scheduler = Object.assign(time.scheduler, { random: () => 1 });
  const phone = webkitAudio();
  const world: World = { time, scheduler, phone, voice: 0, dead: false };
  const { peers, peer } = peerFactory(provider.offer, world);
  const { relay, store, runTool, notify } = relayServer(world, live, provider);
  const net = network(world, relay);
  const devices: Devices = { elements: [], contexts: [] };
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
  const mobile = new MobileCall(view as unknown as Window & typeof globalThis, () => {}, false);
  /** Call sounds that started, each with what the phone did at that moment. */
  const sounds: { name: string; audible: boolean }[] = [];
  const states: CallState[] = [];
  /** The current media connection carries a live, switched on microphone to the provider. */
  const sending = () => {
    const track = peers.at(-1)?.sent();
    return track?.readyState === 'live' && track.enabled;
  };
  /** The current media connection's voice plays aloud. */
  const hearing = () => {
    const audio = devices.elements.at(-1);
    return (
      !!audio &&
      !audio.paused &&
      // iOS ignores the volume, which fades in from zero, and silences only a muted element.
      !audio.muted &&
      audio.srcObject === peers.at(-1)?.heard
    );
  };
  const audible = () =>
    client.phase === 'active' &&
    phone.capture() === 'active' &&
    hearing() &&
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
        audioRunning: effects.running,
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
    { mobile, scheduler },
  );
  live.audible = audible;
  call.watch!();
  async function run(ms = 0): Promise<void> {
    await settle();
    for (let passed = 0; passed < ms; passed += 100) {
      for (const context of devices.contexts) context.render(100);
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
    /** The provider's media stops arriving while the socket stays. */
    loseMedia() {
      world.dead = true;
      world.voice = 0;
    },
    /** A new connection delivers again. */
    restoreMedia() {
      world.dead = false;
    },
    async start() {
      phone.tap(() => call.start(() => Promise.resolve()));
      await run(3000);
    },
    mute(muted: boolean) {
      phone.tap(() => call.mute(muted));
    },
    /** The person taps Stop. */
    stop() {
      phone.tap(() => call.stopPlayback());
    },
    /** The person sends a typed message into the call. */
    type() {
      relay.typedActivity(true);
    },
    runTool,
    notify,
    /** The person taps Resume audio. */
    resume() {
      phone.tap(() => call.resumeAudio?.());
    },
    /** How often the server was told that the caller can hear and be heard. */
    reports: () => store.events(0).filter(({ type }) => type === 'playback.audio_running').length,
    /** What the caller has without touching the phone: OVH hears them and they hear OVH. */
    conversation() {
      return {
        phase: states.at(-1)!.phase,
        resumeButton: states.at(-1)!.audioInterrupted === true,
        microphone: phone.capture(),
        sending: sending(),
        hearing: hearing(),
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
