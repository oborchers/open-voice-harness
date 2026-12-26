import { expect, test } from 'bun:test';
import { webkitAudio } from '../fixtures/webkit-audio';
import { MobileCall } from '../../apps/web/platform/mobile-call';
import { CallDiagnostics } from '../../apps/web/platform/call-diagnostics';
import type { AudioPaths } from '../../apps/web/client/ports';
import { virtualTime } from './time';
import { createCall } from '../../apps/web/platform/call';
import type { CallState, Phase } from '../../apps/web/state/call';
import type { ClientFactory } from '../../apps/web/platform/call';

class ScreenLock {
  released = false;
  release() {
    this.released = true;
    return Promise.resolve();
  }
}

function phone() {
  const webkit = webkitAudio();
  const switchMicrophone = webkit.mediaSession.setMicrophoneActive;
  // The page holds the capture that the tap granted.
  void webkit.mediaDevices.getUserMedia();
  const page = webkit.document;
  const session = webkit.audioSession;
  const handlers = webkit.handlers;
  const microphone: boolean[] = [];
  const locks: ScreenLock[] = [];
  let pending = () => Promise.resolve(new ScreenLock());
  // Some browsers return nothing or throw, which single tests replay.
  const media: Omit<typeof webkit.mediaSession, 'setMicrophoneActive'> & {
    setMicrophoneActive(active: boolean): Promise<void> | void;
  } = webkit.mediaSession;
  media.setMicrophoneActive = (active) => {
    microphone.push(active);
    return switchMicrophone(active);
  };
  const navigator = {
    platform: 'iPhone',
    userAgent: 'iPhone',
    maxTouchPoints: 5,
    audioSession: session,
    mediaSession: media,
    wakeLock: {
      async request(kind: string) {
        expect(kind).toBe('screen');
        const lock = await pending();
        locks.push(lock);
        return lock;
      },
    },
  };
  const view = Object.assign(new EventTarget(), {
    navigator,
    document: page,
    MediaMetadata: class {
      constructor(init: MediaMetadataInit) {
        Object.assign(this, init);
      }
    },
  });
  return {
    webkit,
    session,
    media,
    handlers,
    microphone,
    locks,
    navigator,
    put: webkit.visible,
    view,
    window: view as unknown as Window & typeof globalThis,
    request(next: typeof pending) {
      pending = next;
    },
  };
}

const ready = { phase: 'active', status: 'ready' } as const;

test('iPhone call metadata, native actions and screen lock follow the active call', async () => {
  const f = phone();
  const events: string[] = [];
  const controls: string[] = [];
  const mobile = new MobileCall(
    f.window,
    (event, detail) => events.push(event + ' ' + detail),
    undefined,
  );
  const unwatch = mobile.watch(() => controls.push('returned'));
  mobile.begin({ finish: () => controls.push('finish'), toggleMute: () => controls.push('mute') });
  expect(f.session.type).toBe('play-and-record');
  mobile.update({ phase: 'starting', status: 'starting' });
  expect(f.locks).toHaveLength(0);
  mobile.update(ready);
  await Bun.sleep(0);
  expect(f.locks).toHaveLength(1);
  expect(f.media.metadata).toMatchObject({ title: 'OVH', artist: 'Listening' });
  expect(f.media.playbackState).toBe('playing');
  // The capture of the tap is on already, and only a tap may switch it on.
  expect(f.microphone).toEqual([]);

  mobile.output(true);
  mobile.mute(true);
  expect(f.media.metadata?.artist).toBe('Speaking');
  expect(f.media.playbackState).toBe('playing');
  expect(f.microphone).toEqual([false]);
  mobile.output(false);
  expect(f.media.metadata?.artist).toBe('Microphone muted');
  mobile.mute(false);
  mobile.update({ phase: 'standby', status: 'closed' });
  expect(f.media.metadata?.artist).toBe('Standing by');
  expect(f.media.playbackState).toBe('playing');
  mobile.update({ phase: 'reconnecting', status: 'lost' });
  expect(f.media.metadata?.artist).toBe('Reconnecting');

  f.put(false);
  await f.locks[0]!.release();
  f.view.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
  expect(f.locks).toHaveLength(1);
  f.put(true);
  f.view.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  await Bun.sleep(0);
  expect(f.locks).toHaveLength(2);
  f.session.state = 'interrupted';
  f.session.dispatchEvent(new Event('statechange'));
  expect(mobile.audioInterrupted()).toBe(true);
  mobile.update({ ...ready, audioInterrupted: true });
  expect(f.media.metadata?.artist).toBe('Audio interrupted');
  expect(events).toContain('visibilitychange hidden');
  expect(events).toContain('pagehide cached page');
  expect(events).toContain('pageshow cached page');
  expect(events).toContain('audio session interrupted');

  f.handlers.get('togglemicrophone')?.();
  f.handlers.get('hangup')?.();
  expect(controls).toEqual(['returned', 'returned', 'returned', 'mute', 'finish']);
  mobile.update({ phase: 'idle', status: 'ended' });
  expect(f.session.type).toBe('auto');
  expect(f.handlers.get('hangup')).toBeNull();
  expect(f.media.metadata).toBeNull();
  expect(f.media.playbackState).toBe('none');
  expect(f.locks[1]!.released).toBe(true);
  unwatch();
  f.put(false);
  f.put(true);
  expect(controls).toHaveLength(5);
});

test('a lost connection leaves the microphone on, because Safari restores it only in a tap', async () => {
  const f = phone();
  const on = () => f.webkit.capture() === 'active';
  const mobile = new MobileCall(f.window, () => {}, undefined);
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  for (const visible of [true, false]) {
    f.put(visible);
    mobile.update({ phase: 'reconnecting', status: 'lost' });
    expect(on()).toBe(true);
    mobile.update(ready);
    await Bun.sleep(0);
    expect(on()).toBe(true);
  }
  f.put(true);
  f.webkit.tap(() => mobile.mute(true));
  expect(on()).toBe(false);
  mobile.update({ phase: 'reconnecting', status: 'lost' });
  mobile.update(ready);
  expect(on()).toBe(false);
  f.webkit.tap(() => mobile.mute(false));
  expect(on()).toBe(true);
});

test.each(['returns undefined', 'throws synchronously'])(
  'call cleanup completes when setMicrophoneActive %s',
  async (behavior) => {
    const f = phone();
    const mobile = new MobileCall(f.window, () => {}, undefined);
    f.media.setMicrophoneActive = (active) => {
      f.microphone.push(active);
      if (behavior === 'throws synchronously') throw new Error('Unsupported microphone state');
      return undefined;
    };

    mobile.begin({ finish() {}, toggleMute() {} });
    mobile.update(ready);
    await Bun.sleep(0);
    expect(f.media.playbackState).toBe('playing');
    expect(f.locks).toHaveLength(1);
    mobile.update({ phase: 'idle', status: 'ended' });

    expect(f.microphone).toEqual([false]);
    expect(f.session.type).toBe('auto');
    expect(f.handlers.get('hangup')).toBeNull();
    expect(f.handlers.get('togglemicrophone')).toBeNull();
    expect(f.media.metadata).toBeNull();
    expect(f.media.playbackState).toBe('none');
    expect(f.locks[0]!.released).toBe(true);
  },
);

test('an ended call frees the system keys at once and the phone audio after its sound', async () => {
  const f = phone();
  const mobile = new MobileCall(f.window, () => {}, undefined);
  const sound = Promise.withResolvers<void>();
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  mobile.hold(sound.promise);
  mobile.update({ phase: 'idle', status: 'ended' });
  expect(f.handlers.get('hangup')).toBeNull();
  // Switching the microphone off before the sound would mute it on an iPhone.
  expect(f.microphone).toEqual([]);
  expect(f.media.playbackState).toBe('playing');
  expect(f.session.type).toBe('play-and-record');
  sound.resolve();
  await Bun.sleep(0);
  expect(f.microphone).toEqual([false]);
  expect(f.media.metadata).toBeNull();
  expect(f.session.type).toBe('auto');
});

test('a new call during the last sound keeps the audio session and restores the original one', async () => {
  const f = phone();
  const mobile = new MobileCall(f.window, () => {}, undefined);
  const sound = Promise.withResolvers<void>();
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  mobile.hold(sound.promise);
  mobile.update({ phase: 'idle', status: 'ended' });
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  sound.reject(new Error('close failed'));
  await Bun.sleep(0);
  expect(f.session.type).toBe('play-and-record');
  mobile.update({ phase: 'idle', status: 'ended' });
  expect(f.session.type).toBe('auto');
});

test('screen lock can remain off, reject or resolve after a call ends', async () => {
  const f = phone();
  const events: string[] = [];
  const mobile = new MobileCall(f.window, (event) => events.push(event), false);
  f.media.setActionHandler = () => {
    throw new Error('Unsupported action');
  };
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  expect(f.locks).toHaveLength(0);
  f.request(() => Promise.reject(new Error('Screen lock is not available')));
  expect(mobile.keepAwake(true)).toBe(true);
  await Bun.sleep(0);
  expect(events).toEqual(['wake lock']);
  let grant!: (lock: ScreenLock) => void;
  f.request(
    () =>
      new Promise<ScreenLock>((resolve) => {
        grant = resolve;
      }),
  );
  mobile.keepAwake(true);
  mobile.keepAwake(false);
  mobile.update({ phase: 'idle', status: 'ended' });
  const stale = new ScreenLock();
  grant(stale);
  await Bun.sleep(0);
  expect(stale.released).toBe(true);
  expect(mobile.keepAwake()).toBe(false);
});

test('desktop keeps its ordinary audio routing when mobile APIs are absent', () => {
  const f = phone();
  Object.assign(f.navigator, {
    platform: 'MacIntel',
    userAgent: 'Mac',
    maxTouchPoints: 0,
    audioSession: undefined,
    mediaSession: undefined,
    wakeLock: undefined,
  });
  const mobile = new MobileCall(f.window, () => {}, undefined);
  expect(mobile.canWake).toBe(false);
  expect(mobile.tapForCapture).toBe(false);
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  mobile.keepAwake(true);
  mobile.output(true);
  mobile.update({ phase: 'idle', status: 'ended' });
  expect(f.locks).toHaveLength(0);
  Object.assign(f.navigator, { maxTouchPoints: 5 });
  expect(new MobileCall(f.window, () => {}, undefined).tapForCapture).toBe(true);
});

test('reloading waits for a new tap, and expiry or cancelling discards recovery', () => {
  const f = phone();
  const mobile = new MobileCall(f.window, () => {}, false);
  const states: CallState[] = [];
  const starts: (string | undefined)[] = [];
  let phase: Phase = 'idle';
  const call = createCall(
    (state) => states.push(state),
    (report) => ({
      get phase() {
        return phase;
      },
      start(_exchanged, token) {
        starts.push(token);
        phase = 'starting';
        report('starting');
        return Promise.resolve();
      },
      stopPlayback() {},
      mute() {},
      finish: () => Promise.resolve(),
    }),
    { mobile },
  );
  call.restore?.('first-token');
  call.restore?.('second-token');
  expect(states.at(-1)).toEqual({
    phase: 'starting',
    status: 'reload_resume',
    audioInterrupted: true,
  });
  call.leave?.();
  expect(states.at(-1)?.status).toBe('reload_resume');
  call.expireReload?.();
  call.resumeAudio?.();
  expect(states.at(-1)).toEqual({ phase: 'idle', status: 'resume_expired' });
  call.restore?.('cancel-token');
  call.finish();
  call.resumeAudio?.();
  expect(states.at(-1)).toEqual({ phase: 'idle', status: 'ended' });
  expect(starts).toEqual([]);
  call.restore?.('live-token');
  call.resumeAudio?.();
  call.resumeAudio?.();
  expect(starts).toEqual(['live-token']);
  expect(states.at(-1)).toEqual({ phase: 'starting', status: 'starting' });
});

test('returning reports an interruption but only a tap tries to resume audio', async () => {
  const f = phone();
  const trace = new CallDiagnostics(() => 'iPhone test');
  const mobile = new MobileCall(f.window, trace.record, false);
  let interrupted = false;
  let phase: Phase = 'idle';
  let reject = true;
  let attempts = 0;
  let last: CallState = { phase, status: '' };
  const factory: ClientFactory = (status) => ({
    get phase() {
      return phase;
    },
    start() {
      phase = 'active';
      status('active');
      return Promise.resolve();
    },
    mute() {},
    finish() {
      phase = 'idle';
      status('ended');
      return Promise.resolve();
    },
    stopPlayback() {},
    audioPaths: () => ({
      capture: interrupted ? ('ended' as const) : ('running' as const),
      playback: !interrupted,
      held: false,
      connection: 0,
    }),
    restartAudio: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')),
    async resumeAudio() {
      attempts++;
      if (reject) throw new Error('Denied');
      interrupted = false;
      await Promise.resolve();
    },
  });
  trace.start();
  const call = createCall(
    (state) => {
      last = state;
    },
    factory,
    { mobile, record: trace.record },
  );
  const stop = call.watch!();
  call.start(() => Promise.resolve());
  f.put(false);
  interrupted = true;
  f.put(true);
  await Bun.sleep(0);
  expect(last.audioInterrupted).toBe(true);
  expect(attempts).toBe(0);
  f.handlers.get('togglemicrophone')?.();
  expect(last.muted).toBe(true);
  call.resumeAudio!();
  await Bun.sleep(0);
  expect(attempts).toBe(1);
  expect(last.status).toBe('audio_resume_failed');
  reject = false;
  call.resumeAudio!();
  await Bun.sleep(0);
  expect(last).toEqual({ phase: 'active', status: 'active', muted: true });
  expect(trace.snapshot()).toContain('audio recovery: resume tapped');
  call.finish();
  expect(last.muted).toBeUndefined();
  stop();
});

test('test diagnostics ignore events before and after the local opt-in', () => {
  const trace = new CallDiagnostics(() => 'Home Screen app / test browser');
  let updates = 0;
  const unsubscribe = trace.subscribe(() => updates++);
  trace.record('received words', 'before');
  expect(trace.snapshot()).toBe('');
  trace.start();
  expect(trace.enabled()).toBe(true);
  trace.record('received words', 'blue lighthouse');
  trace.stop();
  trace.record('received words', 'after');
  expect(trace.enabled()).toBe(false);
  expect(trace.snapshot()).toMatch(/\d{4}-\d{2}-\d{2}T.*browser: Home Screen app \/ test browser/);
  expect(trace.snapshot()).toContain('received words: blue lighthouse');
  expect(trace.snapshot()).not.toContain('before');
  expect(trace.snapshot()).not.toContain('after');
  expect(updates).toBe(3);
  unsubscribe();
  trace.clear();
  expect(trace.snapshot()).toBe('');
  expect(updates).toBe(3);
});

test('the local test log keeps the last 500 single-line events', () => {
  const trace = new CallDiagnostics(() => 'iPhone test');
  trace.start();
  for (let event = 1; event <= 501; event++)
    trace.record('received words', `start\r\nphrase ${event}`);
  const lines = trace.snapshot().split('\n');
  expect(lines).toHaveLength(500);
  expect(lines[0]).toEndWith('start phrase 2');
  expect(lines.at(-1)).toEndWith('start phrase 501');
});

/** A running call whose audio the test sets, on simulated time. */
function liveCall() {
  const f = phone();
  const time = virtualTime();
  const trace = new CallDiagnostics(() => 'Home Screen app / test browser');
  trace.start();
  const mobile = new MobileCall(f.window, trace.record, false);
  const audio: AudioPaths = { capture: 'running', playback: true, held: false, connection: 0 };
  let phase: Phase = 'idle';
  const factory: ClientFactory = (status) => ({
    get phase() {
      return phase;
    },
    start() {
      phase = 'active';
      status('active');
      return Promise.resolve();
    },
    mute() {},
    finish() {
      phase = 'idle';
      status('ended');
      return Promise.resolve();
    },
    stopPlayback() {},
    audioPaths: () => ({ ...audio }),
    audioDiagnostics: () => 'audio.paused=false, context.state=running',
  });
  const states: CallState[] = [];
  const call = createCall((state) => states.push(state), factory, {
    mobile,
    record: trace.record,
    scheduler: time.scheduler,
  });
  call.watch!();
  call.start(() => Promise.resolve());
  return { ...f, call, states, trace, audio, time, state: () => states.at(-1)! };
}

test('unmuting shows no Resume audio while the system restores the microphone', async () => {
  const f = liveCall();
  f.media.setMicrophoneActive = (active: boolean) => {
    f.microphone.push(active);
    // iOS interrupts the session at once when the microphone is switched off.
    f.session.state = active ? 'active' : 'interrupted';
    return Promise.resolve();
  };
  f.call.mute(true);
  f.session.dispatchEvent(new Event('statechange'));
  await Bun.sleep(0);
  expect(f.state()).toEqual({ phase: 'active', status: 'active', muted: true });
  f.audio.capture = 'silent';
  f.call.mute(false);
  await Bun.sleep(0);
  expect(f.microphone).toEqual([false, true]);
  expect(f.state()).toEqual({ phase: 'active', status: 'active' });
  f.time.advance(3000);
  f.audio.capture = 'running';
  f.session.dispatchEvent(new Event('statechange'));
  f.time.advance(20_000);
  expect(f.states.some((state) => state.audioInterrupted)).toBe(false);
  const log = f.trace.snapshot();
  expect(log).toContain(
    'microphone mute: muted=true, audio.paused=false, context.state=running, audioSession.state=interrupted',
  );
  expect(log).toContain('microphone mute: muted=false');
  f.call.finish();
});

test('audio that stays away offers Resume audio after ten seconds', () => {
  const f = liveCall();
  f.session.state = 'interrupted';
  f.session.dispatchEvent(new Event('statechange'));
  f.time.advance(9900);
  expect(f.state().audioInterrupted).toBeUndefined();
  f.time.advance(100);
  expect(f.state().audioInterrupted).toBe(true);
  f.call.finish();
});

test('a microphone that the phone refuses to switch on offers Resume audio at once', async () => {
  const f = liveCall();
  f.call.mute(true);
  await Bun.sleep(0);
  f.audio.capture = 'silent';
  f.media.setMicrophoneActive = () => Promise.reject(new DOMException('No', 'InvalidStateError'));
  f.call.mute(false);
  await Bun.sleep(0);
  expect(f.state().audioInterrupted).toBe(true);
  f.call.finish();
});

test('a microphone that switches on late never undoes the mute key or the hangup', async () => {
  for (const end of ['mute', 'hangup'] as const) {
    const f = liveCall();
    f.call.mute(true);
    await Bun.sleep(0);
    let switchedOn = () => {};
    f.media.setMicrophoneActive = (active: boolean) => {
      f.microphone.push(active);
      return active ? new Promise<void>((resolve) => (switchedOn = resolve)) : Promise.resolve();
    };
    f.call.mute(false);
    if (end === 'mute') f.call.mute(true);
    else f.call.finish();
    f.microphone.length = 0;
    switchedOn();
    await Bun.sleep(0);
    expect(f.microphone).toEqual([false]);
    f.call.finish();
  }
});
