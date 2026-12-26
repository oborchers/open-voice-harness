import { expect, test } from 'bun:test';
import { rtcFixture } from './rtc-fixture';
import { webkitAudio } from '../fixtures/webkit-audio';
import { BrowserDevice, deviceEnvironment } from '../../apps/web/platform/device';
import type { DeviceEnvironment } from '../../apps/web/platform/device';
import { VoiceClient } from '../../apps/web/client/controller';
import { virtualTime } from './time';
import { Earcons } from '../../apps/web/platform/earcons';
import { connectBrowser, signInPath } from '../../apps/web/platform/network';
import { createCall } from '../../apps/web/platform/call';
import { browserEnv } from '../../apps/web/platform/browser';
import {
  captureMicrophone,
  microphoneDevices,
  microphoneKey,
} from '../../apps/web/platform/microphones';
import type { DeviceEvents, DeviceState, ClientPorts } from '../../apps/web/client/ports';
import type { ProbabilityModel, SpeechEvent } from '../../apps/web/audio/detector';
import type { WorkletControl, WorkletEvent } from '../../apps/web/audio/bridge';
import type { AudioWelcome, AudioControl } from '@ovh/core/contracts';

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const welcome: AudioWelcome = {
  type: 'welcome',
  clientGen: 1,
  providerGen: 1,
  playbackEpoch: 1,
  detector: { implementation: 'silero' },
  player: {},
  earcons: true,
  earconAssets: { ready: '/earcons/ready.wav' },
  strings: {},
};
/** The call cannot be heard or cannot hear. */
function missing(device: BrowserDevice): boolean {
  const { capture, playback } = device.audioPaths();
  return capture !== 'running' || !playback;
}

function fixture() {
  const controls: WorkletControl[] = [];
  const states: DeviceState[] = [];
  const audio: WorkletEvent[] = [];
  const speech: SpeechEvent[] = [];
  let changed = () => {};
  let unwatched = 0;
  const sources: MediaStream[] = [];
  let errors = 0;
  let stopped = 0;
  let closed = 0;
  let released = 0;
  let connected = 0;
  let microphone = Promise.resolve(undefined as unknown as MediaStream);
  let module = Promise.resolve();
  let modelLoading: Promise<ProbabilityModel> | undefined;
  const model: ProbabilityModel = {
    probability: () => Promise.resolve(0.9),
    reset() {},
    close() {
      released++;
      return Promise.resolve();
    },
  };
  const port = {
    onmessage: undefined as ((event: { data: WorkletEvent }) => void) | undefined,
    postMessage(control: WorkletControl) {
      controls.push(control);
    },
  };
  const node = {
    port,
    connect() {
      connected++;
    },
    disconnect() {},
  };
  const settings: MediaTrackSettings = {
    sampleRate: 48000,
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  const track = {
    kind: 'audio',
    onended: undefined as (() => void) | undefined,
    onmute: undefined as (() => void) | undefined,
    onunmute: undefined as (() => void) | undefined,
    enabled: true,
    muted: false,
    readyState: 'live',
    getSettings: () => settings,
    stop() {
      stopped++;
    },
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  microphone = Promise.resolve(stream);
  const context = {
    createGain: () => ({
      connect() {},
      disconnect() {},
      gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} },
    }),
    state: 'running',
    sampleRate: 48000,
    currentTime: 1,
    baseLatency: 0.01,
    outputLatency: 0.02,
    destination: {},
    onstatechange: undefined as (() => void) | undefined,
    resume: () => Promise.resolve(),
    close() {
      closed++;
      context.state = 'closed';
      return Promise.resolve();
    },
    audioWorklet: {
      addModule() {
        return module;
      },
    },
    createMediaStreamDestination: () => ({ stream }),
    createMediaStreamSource(value: MediaStream) {
      sources.push(value);
      return node;
    },
    decodeAudioData: () => Promise.resolve({ duration: 0.2 } as AudioBuffer),
    createBufferSource() {
      const source = {
        buffer: null as AudioBuffer | null,
        onended: undefined as (() => void) | undefined,
        connect() {},
        disconnect() {},
        start() {
          source.onended?.();
        },
      };
      return source;
    },
  };
  const phone = webkitAudio();
  // The page captures this track, which lets the voice play without a tap.
  phone.adopt(track as unknown as MediaStreamTrack);
  const element = phone.element();
  const environment: DeviceEnvironment = {
    watchDevices(callback) {
      changed = callback;
      return () => {
        unwatched++;
      };
    },
    context: () => context as unknown as AudioContext,
    microphone: () => microphone,
    node: () => node as unknown as AudioWorkletNode,
    element: () => element as unknown as HTMLAudioElement,
    model: () => modelLoading ?? Promise.resolve(model),
    asset: () => Promise.resolve(new ArrayBuffer(1)),
  };
  const events: DeviceEvents = {
    audio: (value) => audio.push(value),
    speech: (value) => speech.push(value),
    state: (value) => states.push(value),
    error() {
      errors++;
    },
  };
  return {
    context,
    sources,
    change: () => changed(),
    get unwatched() {
      return unwatched;
    },
    environment,
    events,
    controls,
    states,
    audio,
    speech,
    track,
    stream,
    node,
    element,
    settings,
    model,
    emit(value: WorkletEvent) {
      port.onmessage?.({ data: value });
    },
    waitMic(promise: Promise<MediaStream>) {
      microphone = promise;
    },
    waitModule(promise: Promise<void>) {
      module = promise;
    },
    waitModel(promise: Promise<ProbabilityModel>) {
      modelLoading = promise;
    },
    get counts() {
      return { errors, stopped, closed, released, connected };
    },
  };
}
test('the sound key keeps the working tone silent', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  try {
    await device.configure({ ...welcome, earconAssets: { working: '/earcons/working.wav' } });
    await Promise.resolve();
    expect(device.workingTone()).toBeDefined();
    device.setSound(true);
    expect(device.workingTone()).toBeUndefined();
    device.setSound(false);
    expect(device.workingTone()).toBeDefined();
  } finally {
    await device.close();
  }
  expect(device.workingTone()).toBeUndefined();
});

test('microphone and relay output changes are reported with their reason', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  const reported = () =>
    f.states.flatMap(({ intervention }) =>
      intervention ? [`${intervention.target} ${intervention.action} ${intervention.reason}`] : [],
    );
  await device.prepare();
  try {
    await device.configure(welcome);
    device.mute(true);
    device.mute(false);
    // The worklet reports when its ducking really lowers and releases the voice.
    f.emit({ type: 'ducked', ducked: true });
    // Sound off outranks ducking, and ducking that ends meanwhile releases nothing.
    device.setSound(true);
    f.emit({ type: 'ducked', ducked: false });
    f.emit({ type: 'ducked', ducked: true });
    device.setSound(false);
    f.emit({ type: 'ducked', ducked: false });
    // A closed standby stops sending, and waking a muted caller releases nothing.
    device.power('closed');
    device.mute(true);
    device.power('active');
    device.mute(false);
    device.pauseCapture();
    device.stopCapture();
  } finally {
    await device.close();
  }
  expect(reported()).toEqual([
    'microphone paused user_mute',
    'microphone released user_unmute',
    'output lowered speech_suspected',
    'output muted sound_off',
    'output lowered sound_on',
    'output released suspicion_over',
    'microphone paused standby',
    'microphone paused user_mute',
    'microphone released user_unmute',
    'microphone paused capture_paused',
    'microphone paused capture_stopped',
  ]);
});

test('worklet output is sent only after the local hearing-test opt-in', async () => {
  const f = fixture();
  const controls: AudioControl[] = [];
  const device = new BrowserDevice(
    { ...f.events, control: (event) => controls.push(event) },
    f.environment,
  );
  await device.prepare();
  try {
    const event = {
      type: 'hearing-output' as const,
      pcm: Uint8Array.of(0, 32),
      frame: 24000,
      rate: 24000,
      progress: undefined,
    };
    f.emit(event);
    expect(controls).toHaveLength(0);
    await device.configure({ ...welcome, hearingCapture: true });
    f.emit(event);
    f.emit({
      ...event,
      progress: {
        clientGen: 1,
        providerGen: 1,
        playbackEpoch: 1,
        segment: 7,
        samplePosition: 51,
        received: 51,
        rendered: 51,
        discarded: 0,
        missing: 0,
        concealed: 0,
        state: 'running',
        status: 'uncertain',
      },
    });
    expect(controls[0]?.type === 'hearing_pcm' && controls[0].timeMs).toBeGreaterThan(0);
    expect(controls).toMatchObject([
      { type: 'hearing_pcm', pcm: 'ACA=', rate: 24000, frame: 24000 },
      { type: 'hearing_pcm', sourceSegment: 7, sourcePosition: 51 },
    ]);
  } finally {
    await device.close();
  }
});

test('the sound key reaches the worklet and the server, repeats after a new connection and drops hearing evidence while off', async () => {
  const f = fixture();
  const controls: AudioControl[] = [];
  const device = new BrowserDevice(
    { ...f.events, control: (event) => controls.push(event) },
    f.environment,
  );
  await device.prepare();
  try {
    await device.configure({ ...welcome, hearingCapture: true });
    const sounds = () => controls.filter((control) => control.type === 'sound');
    // A call that starts with sound on tells the server nothing.
    expect(sounds()).toEqual([]);
    device.setSound(true);
    expect(f.controls.at(-1)).toMatchObject({ type: 'sound', off: true });
    expect(sounds()).toMatchObject([{ type: 'sound', off: true }]);
    f.emit({
      type: 'hearing-output',
      pcm: Uint8Array.of(0, 32),
      frame: 24000,
      rate: 24000,
      progress: undefined,
    });
    expect(controls.filter((control) => control.type === 'hearing_pcm')).toHaveLength(0);
    // The next connection configures the device again and repeats the state while it is off.
    await device.configure({ ...welcome, hearingCapture: true });
    expect(sounds()).toHaveLength(2);
    expect(f.controls.filter((control) => control.type === 'sound')).toHaveLength(2);
    device.setSound(false);
    expect(f.controls.at(-1)).toMatchObject({ type: 'sound', off: false });
    expect(sounds().at(-1)).toMatchObject({ type: 'sound', off: false });
    await device.configure({ ...welcome, hearingCapture: true });
    expect(sounds()).toHaveLength(3);
  } finally {
    await device.close();
  }
});

test('one context and one stream feed the worklet, Silero, earcons and actual device diagnostics', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  expect(f.counts.connected).toBe(2);
  expect(f.controls[0]).toMatchObject({ type: 'configure' });
  expect(f.states[0]).toMatchObject({
    audioState: 'running',
    sampleRate: 48000,
    captureRate: 48000,
    echoCancellation: true,
    baseLatencyMs: 10,
    outputLatencyMs: 20,
  });
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  expect(f.speech.at(-1)).toMatchObject({
    speaking: true,
    probability: 0.9,
    mode: 'barge-in',
    time: 1000,
  });
  f.emit({ type: 'mic', samples: new Int16Array(480), segment: 0, position: 0 });
  expect(f.audio.at(-1)?.type).toBe('mic');
  device.receive({
    header: {
      version: 1,
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      segment: 0,
      position: 0,
      sampleRate: 24000,
      samples: 1,
    },
    samples: new Int16Array([100]),
  });
  device.stop();
  expect(f.controls.at(-1)).toEqual({ type: 'stop', requestedFrame: 48000 });
  await device.play('ready');
  f.context.state = 'suspended';
  f.context.onstatechange?.();
  expect(f.states.at(-1)?.audioState).toBe('suspended');
  f.track.onended?.();
  expect(f.counts.errors).toBe(0);
  await device.close();
  await device.close();
  f.context.onstatechange?.();
  f.track.onended?.();
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  expect(f.counts).toMatchObject({ stopped: 1, closed: 1, released: 1, errors: 0 });
});
test('manual detector, missing capture settings and disabled earcons use the same device without inference', async () => {
  const f = fixture();
  Reflect.deleteProperty(f.context, 'outputLatency');
  Object.keys(f.settings).forEach((key) => Reflect.deleteProperty(f.settings, key));
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  const manual = {
    ...welcome,
    detector: { implementation: 'manual' },
    earcons: false,
  };
  delete manual.earconAssets;
  await device.configure(manual);
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await device.play('ready');
  await device.close();
  expect(f.counts.released).toBe(0);
  expect(f.states[0]?.captureRate).toBeUndefined();
  const g = fixture();
  const other = new BrowserDevice(g.events, g.environment);
  await other.prepare();
  const result = await other
    .configure({ ...welcome, detector: { implementation: 'unknown' } })
    .then(
      () => '',
      (error: unknown) => String(error),
    );
  expect(result).toContain('Unknown barge-in detector');
  await other.close();
});
test('ending during microphone, module or model loading cannot leave a track or late model alive', async () => {
  const early = fixture();
  const earlyDevice = new BrowserDevice(early.events, early.environment);
  const start = earlyDevice.prepare();
  await earlyDevice.close();
  await start;
  expect(early.counts.stopped).toBe(0);
  const f = fixture();
  let permit!: (stream: MediaStream) => void;
  f.waitMic(
    new Promise((resolve) => {
      permit = resolve;
    }),
  );
  const device = new BrowserDevice(f.events, f.environment);
  const preparing = device.prepare();
  await settle();
  await device.close();
  permit(f.stream);
  await preparing;
  expect(f.counts.stopped).toBe(1);
  const g = fixture();
  let loaded!: () => void;
  g.waitModule(
    new Promise((resolve) => {
      loaded = resolve;
    }),
  );
  const other = new BrowserDevice(g.events, g.environment);
  const modules = other.prepare();
  await settle();
  await other.close();
  loaded();
  await modules;
  expect(g.counts.connected).toBe(0);
  expect(g.counts.stopped).toBe(1);
  const h = fixture();
  let modelReady!: (model: ProbabilityModel) => void;
  h.waitModel(
    new Promise((resolve) => {
      modelReady = resolve;
    }),
  );
  const last = new BrowserDevice(h.events, h.environment);
  await last.prepare();
  const configuring = last.configure(welcome);
  await settle();
  await last.close();
  modelReady(h.model);
  await configuring;
  expect(h.counts.released).toBe(1);
  expect(h.states).toHaveLength(1);
  expect(h.states[0]?.duckingDeviceReason).toBe('unknown');
});
test('earcons respect profile disable, missing names and suspended output', async () => {
  const f = fixture();
  const earcons = new Earcons(f.environment.context(), f.environment.asset);
  await earcons.play('ready');
  await earcons.configure(false, { ready: '/ready.wav' });
  await earcons.play('ready');
  await earcons.configure(true, { ready: '/ready.wav' });
  await earcons.play('missing');
  await earcons.play('ready');
  f.context.state = 'suspended';
  await earcons.play('ready');
});
test('empty per-tone paths never fetch or decode an asset and other tones still load', async () => {
  const f = fixture();
  const loaded: string[] = [];
  const earcons = new Earcons(f.environment.context(), (path) => {
    loaded.push(path);
    return f.environment.asset(path);
  });
  await earcons.configure(true, { ready: '', ended: '/earcons/custom/ended.wav' });
  await earcons.play('ready');
  await earcons.play('ended');
  expect(loaded).toEqual(['/earcons/custom/ended.wav']);
});
test('browser socket uses secure transport, keeps buffered input ordered and exposes lifecycle observations', () => {
  const values: (string | Uint8Array)[] = [];
  let opened = 0;
  let ended = 0;
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    binaryType = '';
    onopen: (() => void) | undefined;
    onclose: (() => void) | undefined;
    onerror: (() => void) | undefined;
    onmessage: ((event: { data: string | ArrayBuffer }) => void) | undefined;
    constructor(
      readonly url: URL,
      readonly protocol: string,
    ) {
      sockets.push(this);
    }
    send(data: string | Uint8Array) {
      values.push(data);
    }
    close() {
      this.readyState = 3;
    }
  }
  const callbacks = {
    open() {
      opened++;
    },
    data(value: string | Uint8Array) {
      values.push(value);
    },
    closed() {
      ended++;
    },
  };
  for (const href of ['https://example.org/', 'http://localhost/']) {
    const link = connectBrowser(callbacks, {
      href,
      Socket: FakeSocket as unknown as typeof WebSocket,
    });
    const socket = sockets.at(-1)!;
    expect(socket.url.protocol).toBe(href.startsWith('https') ? 'wss:' : 'ws:');
    expect(socket.protocol).toBe('ovh.audio.v1');
    expect(link.send('before open')).toBe(false);
    socket.readyState = 1;
    socket.onopen?.();
    expect(link.send('hello')).toBe(true);
    expect(link.send(new Uint8Array([1]))).toBe(true);
    socket.bufferedAmount = 96001;
    expect(link.send('queued after high water')).toBe(true);
    socket.bufferedAmount = 8 * 1024 * 1024;
    expect(link.send('buffer is genuinely full')).toBe(false);
    socket.onmessage?.({ data: 'welcome' });
    socket.onmessage?.({ data: new ArrayBuffer(1) });
    socket.onerror?.();
    socket.onclose?.();
    link.close();
  }
  expect(opened).toBe(2);
  expect(ended).toBe(4);
  expect(values).toHaveLength(10);
});
test('browser platform defaults request browser processing and allow a device-rate fallback', async () => {
  const f = fixture();
  const phone = webkitAudio();
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['AudioContext', 'AudioWorkletNode', 'navigator', 'location'])
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  let attempts = 0;
  const capture: MediaStreamConstraints[] = [];
  const devices: MediaDeviceInfo[] = [
    {
      kind: 'audioinput',
      deviceId: 'default',
      label: 'System microphone',
      groupId: '',
      toJSON: () => ({}),
    },
  ];
  Object.assign(globalThis, {
    AudioContext: class {
      constructor(options?: AudioContextOptions) {
        attempts++;
        if (options) throw new Error('Unsupported rate');
        return f.context;
      }
    },
    AudioWorkletNode: class {
      constructor() {
        return f.node;
      }
    },
    navigator: {
      mediaDevices: {
        enumerateDevices: () => Promise.resolve(devices),
        addEventListener() {},
        removeEventListener() {},
        getUserMedia(constraints: MediaStreamConstraints) {
          capture.push(constraints);
          return phone.mediaDevices.getUserMedia().then(() => f.stream);
        },
      },
    },
  });
  try {
    const context = deviceEnvironment.context();
    expect(attempts).toBe(2);
    expect(await deviceEnvironment.microphone()).toBe(f.stream);
    expect(await deviceEnvironment.devices?.()).toEqual(devices);
    const processing = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    expect(capture).toEqual([{ audio: processing }]);
    expect(deviceEnvironment.node(context)).toBe(f.node as unknown as AudioWorkletNode);
    const failure = await deviceEnvironment.asset('/ignored.wav').then(
      () => '',
      (error: unknown) => String(error),
    );
    expect(failure).toContain('Network access is forbidden');
    Object.assign(globalThis, { location: { href: 'http://localhost/' } });
    const statuses: string[] = [];
    const call = createCall(({ status }) => statuses.push(status), undefined, {
      microphone: () => 'chosen-input',
    });
    call.start(() => Promise.resolve());
    await settle();
    expect(capture.at(-1)).toEqual({
      audio: { ...processing, deviceId: { exact: 'chosen-input' } },
    });
    expect(statuses.at(-1)).toBe('reconnecting');
    call.stopPlayback();
    call.finish();
    await settle();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('a microphone choice and system default take effect when browser storage rejects writes', () => {
  let stored = 'old';
  let writable = false;
  const browser = browserEnv({
    navigator: {},
    localStorage: {
      getItem: () => stored,
      setItem(_key: string, value: string) {
        if (!writable) throw new DOMException('Storage full', 'QuotaExceededError');
        stored = value;
      },
    },
  } as unknown as Window);
  expect(browser.stored(microphoneKey)).toBe('old');
  browser.store(microphoneKey, 'selected');
  expect(browser.stored(microphoneKey)).toBe('selected');
  browser.store(microphoneKey, '');
  expect(browser.stored(microphoneKey)).toBe('');
  writable = true;
  browser.store(microphoneKey, 'new');
  expect(stored).toBe('new');
  stored = 'other-tab';
  expect(browser.stored(microphoneKey)).toBe('other-tab');
});

test('capture falls back to system default when the selected microphone is gone', async () => {
  const { stream } = fixture();
  const requests: MediaStreamConstraints[] = [];
  const media = {
    getUserMedia(constraints: MediaStreamConstraints) {
      requests.push(constraints);
      if (requests.length === 1)
        return Promise.reject(new DOMException('Device removed', 'OverconstrainedError'));
      return Promise.resolve(stream);
    },
  };
  expect(await captureMicrophone(media, 'unplugged')).toBe(stream);
  expect(requests[0]?.audio).toHaveProperty('deviceId', { exact: 'unplugged' });
  expect(requests[1]?.audio).not.toHaveProperty('deviceId');
  for (const request of requests)
    expect(request.audio).toMatchObject({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
});

test('capture reports a permission denial without trying system default', async () => {
  const reason = new DOMException('Denied', 'NotAllowedError');
  let requests = 0;
  const media = {
    getUserMedia() {
      requests++;
      return Promise.reject(reason);
    },
  };
  expect(await captureMicrophone(media, 'headset').catch((error: unknown) => error)).toBe(reason);
  expect(requests).toBe(1);
});

test('browser microphone access lists named inputs while capture is open and releases it', async () => {
  let listener: (() => void) | undefined;
  let capturing = false;
  let offline = false;
  const input = { kind: 'audioinput', deviceId: 'headset', label: 'Headset' };
  const devices = microphoneDevices({
    mediaDevices: {
      enumerateDevices: () =>
        offline
          ? Promise.reject(new Error('Cannot enumerate'))
          : Promise.resolve([
              { kind: 'audiooutput', deviceId: 'speaker' },
              { kind: 'audioinput', deviceId: 'default' },
              { kind: 'audioinput', deviceId: '' },
              { ...input, label: capturing ? input.label : '' },
            ]),
      getUserMedia(constraints: MediaStreamConstraints) {
        expect(constraints).toEqual({ audio: true });
        capturing = true;
        return Promise.resolve({
          getTracks: () => [
            {
              stop: () => {
                capturing = false;
              },
            },
          ],
        });
      },
      addEventListener(_type: string, notice: () => void) {
        listener = notice;
      },
      removeEventListener(_type: string, notice: () => void) {
        expect(listener).toBe(notice);
        listener = undefined;
      },
    },
  } as unknown as Navigator);
  const remove = devices.watch(() => {
    offline = true;
  });
  expect(await devices.list()).toMatchObject([{ ...input, label: '' }]);
  expect(await devices.allow()).toMatchObject([input]);
  expect(capturing).toBe(false);
  listener!();
  expect(await devices.allow().catch((error: unknown) => error)).toMatchObject({
    message: 'Cannot enumerate',
  });
  expect(capturing).toBe(false);
  remove();
  expect(listener).toBeUndefined();
  microphoneDevices({} as Navigator).watch(() => {})();
});

test('reconfigure retains one model and capture; cursor requests come from the worklet and settle on close', async () => {
  const f = fixture();
  let loads = 0;
  f.environment.model = () => {
    loads++;
    return Promise.resolve(f.model);
  };
  const device = new BrowserDevice(f.events, f.environment);
  expect(await device.position()).toBeUndefined();
  await device.prepare();
  await device.configure(welcome);
  await device.configure({ ...welcome, clientGen: 2, providerGen: 2, playbackEpoch: 2 });
  expect(loads).toBe(1);
  expect(f.counts.stopped).toBe(0);
  const waiting = device.position();
  expect(f.controls.at(-1)).toEqual({ type: 'position' });
  const progress = {
    clientGen: 2,
    providerGen: 2,
    playbackEpoch: 2,
    segment: 7,
    samplePosition: 300,
    received: 400,
    rendered: 300,
    discarded: 0,
    missing: 0,
    concealed: 0,
    state: 'running' as const,
    status: 'uncertain' as const,
  };
  f.emit({ type: 'position', progress });
  expect(await waiting).toEqual(progress);
  f.emit({ type: 'position', progress });
  f.context.state = 'suspended';
  expect(await device.position()).toBeUndefined();
  f.context.state = 'running';
  const closing = device.position();
  await device.close();
  expect(await closing).toBeUndefined();
  expect(f.counts.released).toBe(1);
});
test('hard-budget announcement uses the supplied profile text with local speech', async () => {
  const keys = ['SpeechSynthesisUtterance', 'speechSynthesis'];
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const said: string[] = [];
  class Utterance {
    lang = '';
    onend: (() => void) | undefined;
    onerror: (() => void) | undefined;
    constructor(readonly text: string) {}
  }
  Object.assign(globalThis, {
    SpeechSynthesisUtterance: Utterance,
    speechSynthesis: {
      speak(speech: Utterance) {
        said.push(speech.text);
        expect(speech.lang).toBe('de-DE');
        speech.onend?.();
        speech.onerror?.();
      },
    },
  });
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  try {
    await device.configure({
      ...welcome,
      detector: { implementation: 'manual' },
      language: 'de-DE',
    });
    await device.say('Profile limit text');
    expect(said).toEqual(['Profile limit text']);
  } finally {
    await device.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('power switches the existing detector to wake mode without another model or microphone', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  device.power('closed');
  for (let i = 0; i < 4; i++) {
    f.emit({ type: 'vad', frame: new Float32Array(512) });
    await settle();
  }
  expect(f.speech.some((event) => event.mode === 'wake' && event.speaking)).toBe(true);
  device.power('active');
  device.power('standby');
  expect(f.controls.filter((control) => control.type === 'power')).toEqual([
    { type: 'power', state: 'closed' },
    { type: 'power', state: 'active' },
    { type: 'power', state: 'standby' },
  ]);
  await device.close();
  expect(f.counts.released).toBe(1);
  expect(f.counts.stopped).toBe(1);
});

test('profile-selected RTC shares BrowserDevice capture with Silero and suppresses PCM ledger events', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  const order: string[] = [];
  const speech = f.events.speech.bind(f.events);
  f.events.speech = (event) => {
    order.push(event.speaking ? 'speech' : 'silence');
    speech(event);
  };
  f.events.control = (control) => {
    order.push(control.type);
    rtc.events.control?.(control);
  };
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  expect(await device.offer()).toBe('offer');
  rtc.peers[0]!.ontrack?.({ track: rtc.track, streams: [f.stream] });
  await device.answer('answer');
  await rtc.tick();
  await rtc.tick(true);
  // Replay the onset probability from the recorded false stop.
  f.model.probability = () => Promise.resolve(0.6719);
  for (let i = 0; i < 4; i++) {
    f.emit({ type: 'vad', frame: new Float32Array(512) });
    await settle();
  }
  expect(order).toContain('speech');
  expect(order).not.toContain('clear');
  expect(rtc.audios[0]!.muted).toBe(false);
  expect((await device.position())?.discarded).toBe(0);
  device.confirmUser();
  expect(order).toContain('clear');
  rtc.time.advance(15);
  expect(rtc.audios[0]!.muted).toBe(true);
  expect(order.indexOf('speech')).toBeLessThan(order.indexOf('clear'));
  expect(rtc.controls.some((c) => c.type === 'clear')).toBe(true);
  for (let i = 0; i < 10; i++) await rtc.tick();
  await rtc.tick(true);
  rtc.time.advance(15);
  expect(rtc.audios[0]!.muted).toBe(true);
  f.model.probability = () => Promise.resolve(0);
  for (let i = 0; i < 30; i++) {
    f.emit({ type: 'vad', frame: new Float32Array(512) });
    await settle();
  }
  expect(order).toContain('silence');
  for (let i = 0; i < 8; i++) await rtc.tick();
  await rtc.tick(true);
  expect(rtc.audios[0]!.muted).toBe(false);
  f.emit({ type: 'mic', samples: new Int16Array(480), segment: 0, position: 0 });
  expect(f.audio).toEqual([]);
  device.receive({
    header: {
      version: 1,
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      segment: 0,
      position: 0,
      sampleRate: 24000,
      samples: 1,
    },
    samples: new Int16Array([100]),
  });
  expect((await device.position())?.status).toBe('uncertain');
  device.power('standby');
  device.stop();
  await device.configure({ ...welcome, transport: 'webrtc', providerGen: 2 });
  expect(rtc.peers[0]!.closes).toBe(1);
  await device.close();
  expect(f.counts.stopped).toBe(1);
  expect(rtc.time.pending).toBe(0);
});

test('sign-in without a path goes to the app', () => {
  expect(signInPath()).toBe('/auth/login');
  expect(signInPath('')).toBe('/auth/login');
});

test('audio authentication failures return to sign-in while ordinary network loss stays recoverable', async () => {
  const saved = ['WebSocket', 'location'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  const sockets: FakeSocket[] = [];
  let redirects = 0;
  const destinations: string[] = [];
  let closed = 0;
  class FakeSocket {
    onclose?: (event: { code: number }) => void;
    onerror?: () => void;
    constructor() {
      sockets.push(this);
    }
  }
  const events = {
    open() {},
    data() {},
    closed() {
      closed++;
    },
  };
  const location = Object.assign(new URL('https://example.org/'), {
    assign(path: string) {
      destinations.push(path);
      redirects++;
    },
  });
  Object.assign(globalThis, { WebSocket: FakeSocket, location });
  try {
    connectBrowser(events);
    sockets.at(-1)!.onclose?.({ code: 4401 });
    sockets.at(-1)!.onerror?.(); // The default session check encounters the unit network guard.
    await settle();
    expect(redirects).toBe(1);
    expect(destinations).toEqual(['/auth/login']);
    for (const status of [401, 200]) {
      connectBrowser(events, {
        href: 'https://example.org/',
        Socket: FakeSocket as unknown as typeof WebSocket,
        signIn() {
          redirects++;
        },
        checkAuth: () => Promise.resolve(status),
      });
      sockets.at(-1)!.onerror?.();
      await settle();
    }
    expect(redirects).toBe(2);
    expect(closed).toBe(4);

    for (const path of ['/settings/voice', '/index.html']) {
      location.pathname = path;
      connectBrowser(events);
      sockets.at(-1)!.onclose?.({ code: 4401 });
    }
    expect(destinations.slice(1)).toEqual([
      '/auth/login?returnTo=%2Fsettings%2Fvoice',
      '/auth/login',
    ]);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('microphone diagnostics distinguish captured, muted, suspended and ended tracks', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  expect(f.states.at(-1)?.microphoneState).toBe('on');
  f.track.muted = true;
  f.track.onmute?.();
  expect(f.states.at(-1)?.microphoneState).toBe('paused');
  f.track.muted = false;
  f.track.onunmute?.();
  expect(f.states.at(-1)?.microphoneState).toBe('on');
  f.context.state = 'suspended';
  f.context.onstatechange?.();
  expect(f.states.at(-1)?.microphoneReason).toBe('context_suspended');
  f.track.readyState = 'ended';
  f.track.onended?.();
  expect(f.states.at(-1)?.microphoneState).toBe('off');
  await device.close();
});

test('a muted microphone stays muted until it is opened again', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  device.mute(true);
  expect(f.track.enabled).toBe(false);
  expect(f.states.at(-1)?.microphoneState).toBe('paused');
  device.mute(false);
  expect(f.track.enabled).toBe(true);
  expect(f.states.at(-1)?.microphoneState).toBe('on');
  await device.close();
});
test('a muted caller needs no microphone, and an unmuted one is silent until its track returns', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment, true);
  await device.prepare();
  await device.configure(welcome);
  device.mute(true);
  f.track.muted = true;
  f.track.onmute?.();
  expect(device.audioPaths().capture).toBe('running');
  device.mute(false);
  expect(device.audioPaths()).toMatchObject({ capture: 'silent', playback: true });
  expect(device.audioDiagnostics()).toBe('audio.paused=unavailable, context.state=running');
  f.track.muted = false;
  f.track.onunmute?.();
  expect(device.audioPaths().capture).toBe('running');
  await device.close();
});
test('on a phone the microphone switches on first and the connection sound waits for the clock', async () => {
  for (const tapForCapture of [true, false]) {
    const f = fixture();
    let switchedOn = Number.NaN;
    // The audio clock stands still for 250 ms after the microphone switches on.
    Object.defineProperty(f.context, 'currentTime', {
      get: () => {
        const now = performance.now();
        const stalled = Math.min(Math.max(now - switchedOn, 0), 250);
        return (now - (Number.isNaN(stalled) ? 0 : stalled)) / 1000;
      },
    });
    const device = new BrowserDevice(f.events, f.environment, tapForCapture);
    await device.prepare();
    await device.configure(welcome);
    await settle();
    device.mute(true);
    device.mute(false);
    expect(f.track.enabled).toBe(true);
    switchedOn = performance.now();
    let startedAt = Number.NaN;
    let resolve = () => {};
    const started = new Promise<void>((done) => (resolve = done));
    void device.play(
      'ready',
      () => {
        startedAt = performance.now();
        resolve();
      },
      () => true,
    );
    // Only the phone waits. Elsewhere the sound starts in the same task.
    expect(Number.isNaN(startedAt)).toBe(tapForCapture);
    await started;
    // Timers can only run late, so the lower bound holds on a loaded machine.
    if (tapForCapture) expect(startedAt - switchedOn).toBeGreaterThanOrEqual(400);
    await device.close();
  }
});
test('a WebRTC offer keeps its input muted through the answer until the provider is ready', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  expect(f.track.enabled).toBe(true);
  await device.offer();
  expect(f.track.enabled).toBe(false);
  await device.answer('answer');
  device.mute(true);
  device.mute(false);
  expect(f.track.enabled).toBe(false);
  device.rtcProviderReady(true);
  expect(f.track.enabled).toBe(true);
  device.rtcProviderReady(false);
  expect(f.track.enabled).toBe(false);
  device.mute(true);
  device.rtcProviderReady(true);
  expect(f.track.enabled).toBe(false);
  device.mute(false);
  device.rtcProviderReady(false);
  device.disconnect();
  expect(f.track.enabled).toBe(true);
  await device.close();
});
test('capture release stops the track synchronously and close does not stop it twice', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  expect(device.stopCapture()).toBe(1000);
  expect(f.counts.stopped).toBe(1);
  await device.close();
  expect(f.counts.stopped).toBe(1);
});

test('hangup pauses capture and recovery while retaining microphone and RTC peer until release', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  await device.answer('answer');
  device.rtcProviderReady(true);
  expect(f.track.enabled).toBe(true);
  expect(device.pauseCapture()).toBe(1000);
  expect(f.track.enabled).toBe(false);
  expect(f.counts.stopped).toBe(0);
  expect(rtc.peers[0]!.closes).toBe(0);
  f.context.state = 'suspended';
  f.context.onstatechange?.();
  f.context.state = 'running';
  f.context.onstatechange?.();
  f.change();
  await settle();
  expect(f.sources).toEqual([f.stream]);
  expect(f.counts.stopped).toBe(0);
  // The voice that the hang-up stopped stays stopped when the context resumes.
  expect(device.rtc!.stopped).toBe(false);
  device.stopCapture();
  expect(f.counts.stopped).toBe(1);
  expect(rtc.peers[0]!.closes).toBe(0);
  await device.close();
  expect(rtc.peers[0]!.closes).toBe(1);
});

test('muting while a replacement microphone is being swapped in silences it too', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  let done!: () => void;
  rtc.peers[0]!.sender.replaceTrack = () =>
    new Promise((resolve) => {
      done = resolve;
    });
  const next = replacement();
  f.waitMic(Promise.resolve(next.stream));
  f.change();
  await settle();
  expect([f.track.enabled, next.track.enabled]).toEqual([false, false]);
  device.mute(true);
  expect([f.track.enabled, next.track.enabled]).toEqual([false, false]);
  done();
  await settle();
  expect(next.track.enabled).toBe(false);
  await device.close();
});

function replacement() {
  let stopped = 0;
  const track = {
    kind: 'audio',
    readyState: 'live',
    enabled: true,
    muted: false,
    getSettings: () => ({ sampleRate: 44100 }),
    stop() {
      stopped++;
    },
    onended: undefined as (() => void) | undefined,
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  return {
    stream,
    track,
    get stopped() {
      return stopped;
    },
  };
}

test('devicechange replaces RTC capture and Silero input, retaining peer, mute, generations and reportable device types', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  let contextSink = '';
  f.environment.audioOutput = 'headset';
  Object.assign(f.context, {
    setSinkId: (sink: string) => {
      contextSink = sink;
      return Promise.resolve();
    },
  });
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  const peer = rtc.peers[0]!;
  peer.ontrack?.({ track: rtc.track, streams: [f.stream] });
  await device.answer('answer');
  await rtc.tick(true);
  device.stop();
  rtc.time.advance(15);
  const cursor = await device.position();
  const next = replacement();
  f.waitMic(Promise.resolve(next.stream));
  f.change();
  await settle();
  expect(peer.sender.track).toBe(next.track as unknown as MediaStreamTrack);
  expect(f.sources).toEqual([f.stream, next.stream]);
  expect(f.counts.stopped).toBe(1);
  expect(next.stopped).toBe(0);
  expect(rtc.peers).toHaveLength(1);
  expect(peer.closes).toBe(0);
  expect(rtc.audios).toHaveLength(1);
  expect(rtc.audios[0]!.muted).toBe(true);
  expect(contextSink).toBe('headset');
  expect(await device.position()).toEqual(cursor);
  expect(f.states.at(-1)).toMatchObject({
    deviceChangeReason: 'devicechange',
    previousDevice: 'audioinput',
    nextDevice: 'audioinput',
    captureRate: 44100,
  });
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  expect(f.speech.at(-1)?.speaking).toBe(true);
  await device.close();
  expect(next.stopped).toBe(1);
  expect(f.unwatched).toBe(1);
  expect(f.counts.errors).toBe(0);
});

test('ended capture and context resume recover without a fatal device error, even after a temporary missing microphone', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  f.environment.microphone = () => Promise.reject(new Error('No device yet'));
  f.track.onended?.();
  await settle();
  expect(f.states.at(-1)?.microphoneReason).toBe('device_change_failed');
  expect(f.counts.errors).toBe(0);
  const next = replacement();
  f.environment.microphone = () => Promise.resolve(next.stream);
  f.context.state = 'suspended';
  f.context.onstatechange?.();
  f.context.state = 'running';
  f.context.onstatechange?.();
  await settle();
  expect(f.sources.at(-1)).toBe(next.stream);
  expect(f.states.at(-1)?.deviceChangeReason).toBe('context_resumed');
  const last = replacement();
  f.environment.microphone = () => Promise.resolve(last.stream);
  next.track.onended?.();
  await settle();
  expect(f.states.at(-1)?.deviceChangeReason).toBe('track_ended');
  expect(f.sources.at(-1)).toBe(last.stream);
  await device.close();
});

test('overlapping device changes discard stale capture and shutdown invalidates pending acquisition', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  let resolve!: (stream: MediaStream) => void;
  let calls = 0;
  const next = replacement();
  f.environment.microphone = () => {
    calls++;
    return calls === 1
      ? new Promise((done) => {
          resolve = done;
        })
      : Promise.resolve(next.stream);
  };
  f.change();
  await settle();
  f.change();
  f.change();
  const stale = replacement();
  resolve(stale.stream);
  await settle();
  expect(stale.stopped).toBe(1);
  expect(calls).toBe(2);
  expect(f.sources).toEqual([f.stream, next.stream]);
  f.environment.microphone = () =>
    new Promise((done) => {
      resolve = done;
    });
  f.change();
  await settle();
  device.stopCapture();
  const late = replacement();
  resolve(late.stream);
  await settle();
  expect(late.stopped).toBe(1);
  expect(f.sources).toHaveLength(2);
  f.change();
  next.track.onended?.();
  await settle();
  expect(f.sources).toHaveLength(2);
  await device.close();
  expect(f.unwatched).toBe(1);
});

test('invalid replacement capture is released while existing capture remains usable', async () => {
  const f = fixture();
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  const next = replacement();
  next.track.readyState = 'ended';
  f.waitMic(Promise.resolve(next.stream));
  f.change();
  await settle();
  expect(next.stopped).toBe(1);
  expect(f.sources).toEqual([f.stream]);
  expect(f.states.at(-1)?.microphoneReason).toBe('device_change_failed');
  await device.close();
});

test('ending during RTC replaceTrack stops both old and pending capture synchronously', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  let done!: () => void;
  rtc.peers[0]!.sender.replaceTrack = () =>
    new Promise((resolve) => {
      done = resolve;
    });
  const next = replacement();
  f.waitMic(Promise.resolve(next.stream));
  f.change();
  await settle();
  expect(next.stopped).toBe(0);
  device.stopCapture();
  expect(f.counts.stopped).toBe(1);
  expect(next.stopped).toBe(1);
  done();
  await settle();
  expect(next.stopped).toBe(1);
  expect(f.sources).toEqual([f.stream]);
  await device.close();
});

test('output sink rejection preserves capture success diagnostics and attempts both output paths', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  Object.assign(f.context, { setSinkId: () => Promise.reject(new Error('Output reset denied')) });
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  device.rtcProviderReady(true);
  let outputAttempts = 0;
  Object.assign(rtc.audios[0]!, {
    setSinkId: () => {
      outputAttempts++;
      return Promise.reject(new Error('Output unavailable'));
    },
  });
  const next = replacement();
  f.waitMic(Promise.resolve(next.stream));
  f.change();
  await settle();
  expect(outputAttempts).toBe(1);
  expect(f.sources.at(-1)).toBe(next.stream);
  expect(f.states.at(-1)).toMatchObject({
    deviceChangeReason: 'devicechange',
    microphoneState: 'on',
    microphoneReason: 'track_state',
  });
  expect(f.states.some((s) => s.microphoneReason === 'device_change_failed')).toBe(false);
  expect(f.counts.errors).toBe(0);
  await device.close();
});

test('a successful superseded RTC swap remains live when the newer capture request fails', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  device.rtcProviderReady(true);
  const sender = rtc.peers[0]!.sender;
  let done!: () => void;
  sender.replaceTrack = (track) => {
    sender.track = track;
    return new Promise((resolve) => {
      done = resolve;
    });
  };
  const next = replacement();
  f.waitMic(Promise.resolve(next.stream));
  f.change();
  await settle();
  f.environment.microphone = () => Promise.reject(new Error('No replacement device'));
  f.change();
  done();
  await settle();
  expect(sender.track).toBe(next.track as unknown as MediaStreamTrack);
  expect(next.stopped).toBe(0);
  expect(f.sources.at(-1)).toBe(next.stream);
  expect(f.counts.stopped).toBe(1);
  expect(f.states.at(-1)).toMatchObject({
    microphoneState: 'on',
    microphoneReason: 'device_change_failed',
  });
  expect(f.counts.errors).toBe(0);
  await device.close();
  expect(next.stopped).toBe(1);
});

test('independent suspicion reaches PCM before confirmed speech, using one inference', async () => {
  const f = fixture();
  let value = 0.55;
  let calls = 0;
  f.model.probability = () => {
    calls++;
    return Promise.resolve(value);
  };
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  expect(f.controls.at(-1)).toEqual({ type: 'duck', speaking: true, time: 1000 });
  expect(f.states.some((s) => s.ducking === true && s.duckProbability === 0.55)).toBe(true);
  expect(f.speech).toHaveLength(0);
  value = 0.9;
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  expect(f.speech.at(-1)?.speaking).toBe(true);
  value = 0.1;
  for (let i = 0; i < 3; i++) {
    f.emit({ type: 'vad', frame: new Float32Array(512) });
    await settle();
  }
  expect(f.controls.at(-1)).toEqual({ type: 'duck', speaking: false, time: 1000 });
  f.emit({ type: 'vad', frame: new Float32Array(512) });
  await settle();
  expect(f.speech.at(-1)?.speaking).toBe(true);
  expect(calls).toBe(8);
  await device.close();
});

test('device policy suppresses PCM suspicion, reevaluates active suspicion on switch and preserves confirmed speech', async () => {
  const f = fixture();
  f.settings.groupId = 'microphone';
  let outputGroup = 'headphones';
  f.environment.devices = () =>
    Promise.resolve([
      { kind: 'audiooutput', deviceId: 'default', groupId: outputGroup } as MediaDeviceInfo,
    ]);
  let probability = 0.55;
  f.model.probability = () => Promise.resolve(probability);
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  const frame = async () => {
    f.emit({ type: 'vad', frame: new Float32Array(512) });
    await settle();
  };
  await frame();
  await frame();
  expect(f.controls.filter((c) => c.type === 'duck')).toEqual([]);
  expect(
    f.states.some((s) => s.duckingDeviceReason === 'different_group' && s.duckingAllowed === false),
  ).toBe(true);
  outputGroup = 'microphone';
  f.change();
  await settle();
  expect(f.controls).toContainEqual({ type: 'duck', speaking: true, time: 1000 });
  outputGroup = 'headphones';
  f.change();
  await settle();
  expect(f.controls.at(-1)).toEqual({ type: 'duck', speaking: false, time: 1000 });
  probability = 0.9;
  await frame();
  await frame();
  expect(f.speech.at(-1)?.speaking).toBe(true);
  expect(f.controls.at(-1)).toMatchObject({ type: 'speech', event: { speaking: true } });
  await device.close();
});

test('failed device enumeration falls back to unknown and retains suspicion ducking', async () => {
  const f = fixture();
  f.environment.devices = () => Promise.reject(new Error('Unavailable'));
  const device = new BrowserDevice(f.events, f.environment);
  await device.prepare();
  await device.configure(welcome);
  expect(f.states.some((s) => s.duckingDeviceReason === 'unknown' && s.duckingAllowed)).toBe(true);
  await device.close();
});

test('iPhone capture starts in the tap and only a new tap replaces an ended track', async () => {
  const f = fixture();
  const rtc = rtcFixture(f.stream);
  f.environment.rtc = rtc.environment;
  let resume!: () => void;
  f.context.resume = () =>
    new Promise((resolve) => {
      resume = resolve;
    });
  let captures = 0;
  let next = f.stream;
  const requests: MediaStreamConstraints[] = [];
  f.environment.microphone = () =>
    captureMicrophone({
      getUserMedia(constraints = {}) {
        captures++;
        requests.push(structuredClone(constraints));
        return Promise.resolve(next);
      },
    });
  const device = new BrowserDevice(f.events, f.environment, true);
  const started = device.prepare();
  expect(captures).toBe(1);
  resume();
  await started;
  await device.configure({ ...welcome, transport: 'webrtc' });
  await device.offer();
  device.disconnect();
  await device.configure({ ...welcome, transport: 'webrtc', providerGen: 2 });
  await device.offer();
  expect(captures).toBe(1);
  expect(rtc.peers[1]!.sender.track).toBe(f.track as unknown as MediaStreamTrack);
  device.mute(true);
  f.track.readyState = 'ended';
  f.track.onended?.();
  f.change();
  await settle();
  // A muted caller needs no microphone, so nothing asks for one.
  expect(missing(device)).toBe(false);
  expect(captures).toBe(1);

  const replacementTrack = replacement();
  next = replacementTrack.stream;
  const recovered = device.resumeAudio();
  expect(captures).toBe(2);
  resume();
  await recovered;
  expect(missing(device)).toBe(false);
  expect(replacementTrack.track.enabled).toBe(false);
  expect(rtc.peers[1]!.sender.track).toBe(replacementTrack.track as unknown as MediaStreamTrack);
  expect(rtc.peers).toHaveLength(2);
  expect(requests).toEqual([
    { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
    { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
  ]);
  await device.close();
});

test('device starts the configured dialing loop and cannot restart it after ready or close', async () => {
  for (const ending of ['ready', 'close', 'disabled', 'running']) {
    const f = fixture();
    let starts = 0;
    let stops = 0;
    let disconnected = 0;
    const source = {
      buffer: null as AudioBuffer | null,
      loop: false,
      onended: undefined as (() => void) | undefined,
      connect() {},
      disconnect() {
        disconnected++;
      },
      start() {
        starts++;
      },
      stop() {
        stops++;
        source.onended?.();
      },
    };
    f.context.createBufferSource = () => source;
    let loaded!: (bytes: ArrayBuffer) => void;
    f.environment.asset = () =>
      new Promise((resolve) => {
        loaded = resolve;
      });
    const device = new BrowserDevice(f.events, f.environment);
    await device.prepare();
    device.setDialing(true);
    expect(starts).toBe(0);
    const configured = device.configure({
      ...welcome,
      detector: { implementation: 'manual' },
      earcons: ending !== 'disabled',
      earconAssets: { dialing: '/earcons/dialing.wav' },
    });
    if (ending === 'ready') device.setDialing(false);
    if (ending === 'close') await device.close();
    if (ending !== 'disabled') loaded(new ArrayBuffer(1));
    await configured;
    expect(starts).toBe(ending === 'running' ? 1 : 0);
    if (ending === 'running') {
      expect(source.loop).toBe(true);
      device.setDialing(false);
      expect(stops).toBe(1);
      expect(disconnected).toBe(1);
    }
    await device.close();
    device.setDialing(true);
    expect(starts).toBe(ending === 'running' ? 1 : 0);
  }
});

test('a real device and controller reach ready while non-dialing sound downloads remain stalled', async () => {
  const f = fixture();
  const time = virtualTime();
  let network!: Parameters<ClientPorts['connect']>[0];
  let loaded!: (value: ArrayBuffer) => void;
  const paths: string[] = [];
  const playing: { loop: boolean }[] = [];
  f.environment.asset = (path) => {
    paths.push(path);
    if (path === '/dialing.wav')
      return new Promise((resolve) => {
        loaded = resolve;
      });
    return new Promise(() => {});
  };
  f.context.createBufferSource = () => {
    const source = {
      buffer: null as AudioBuffer | null,
      loop: false,
      onended: undefined as (() => void) | undefined,
      connect() {},
      disconnect() {},
      start() {
        playing.push(source);
      },
      stop() {
        source.onended?.();
      },
    };
    return source;
  };
  const client = new VoiceClient({
    device: (events) => new BrowserDevice(events, f.environment),
    scheduler: time.scheduler,
    status() {},
    connect(events) {
      network = events;
      return { send: () => true, close() {} };
    },
  });
  await client.start();
  network.open();
  network.data(
    JSON.stringify({
      ...welcome,
      detector: { implementation: 'manual' },
      earconAssets: {
        dialing: '/dialing.wav',
        ready: '/ready.wav',
        ended: '/ended.wav',
        lost: '/lost.wav',
        restored: '/restored.wav',
        standby: '/standby.wav',
        wake: '/wake.wav',
      },
    }),
  );
  await settle();
  expect(paths).toEqual(['/dialing.wav']);
  expect(playing).toHaveLength(0);
  loaded(new ArrayBuffer(1));
  await settle();
  expect(playing).toHaveLength(1);
  expect(playing[0]!.loop).toBe(true);
  expect(paths).toHaveLength(7);
  expect(client.phase).toBe('starting');
  network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(client.phase).toBe('active');
  expect(playing).toHaveLength(1);
  await client.finish();
});

test('an iPhone plays the voice of a WebSocket call through a media element', async () => {
  const f = fixture();
  let health = 0;
  const events = { ...f.events, health: () => health++ };
  const phone = new BrowserDevice(events, f.environment, true);
  await phone.prepare();
  await phone.configure(welcome);
  expect(f.element).toMatchObject({ srcObject: f.stream, paused: false });
  // Leftovers of the voice must not turn the voice down.
  expect(f.controls).toContainEqual({ type: 'duck-policy', allowed: false });
  const learning = () => f.controls.filter(({ type }) => type === 'learn-echo').length;
  expect(learning()).toBe(1);
  expect(missing(phone)).toBe(false);
  // The phone pauses the element, for example for another call.
  await settle();
  const before = health;
  f.element.pause();
  await settle();
  expect(health).toBe(before + 1);
  expect(missing(phone)).toBe(true);
  // What nobody hears does not count as played, also after a reconnect.
  expect(f.controls.at(-1)).toEqual({ type: 'sound', off: true });
  f.controls.length = 0;
  await phone.configure(welcome);
  expect(f.controls).toContainEqual({ type: 'sound', off: true });
  await phone.resumeAudio();
  // A reconnect in the same call does not hide the microphone again.
  expect(learning()).toBe(0);
  await settle();
  expect(f.controls.at(-1)).toEqual({ type: 'sound', off: false });
  await phone.resumeAudio();
  expect(f.element.paused).toBe(false);
  expect(missing(phone)).toBe(false);
  await phone.close();
  expect(f.element).toMatchObject({ srcObject: null, paused: true });

  const g = fixture();
  const desktop = new BrowserDevice(g.events, g.environment);
  await desktop.prepare();
  await desktop.configure(welcome);
  expect(g.element.srcObject).toBeNull();
  expect(g.controls).not.toContainEqual({ type: 'learn-echo' });
  expect(g.controls).toContainEqual({ type: 'duck-policy', allowed: true });
  await desktop.close();
});

test('an iPhone that refuses to play the voice offers to resume the audio', async () => {
  const f = fixture();
  let health = 0;
  f.element.play = () => Promise.reject(new DOMException('Refused', 'NotAllowedError'));
  const phone = new BrowserDevice({ ...f.events, health: () => health++ }, f.environment, true);
  await phone.prepare();
  await phone.configure(welcome);
  await settle();
  expect(health).toBe(1);
  expect(missing(phone)).toBe(true);
  const sound = f.controls.filter(({ type }) => type === 'sound');
  expect(sound.at(-1)).toEqual({ type: 'sound', off: true });
  await phone.close();
});
