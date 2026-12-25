import { expect, test } from 'bun:test';
import { MobileCall } from '../../apps/web/platform/mobile-call';
import { CallDiagnostics } from '../../apps/web/platform/call-diagnostics';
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
  const page = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  const session = Object.assign(new EventTarget(), { type: 'auto', state: 'inactive' });
  const handlers = new Map<string, (() => void) | null>();
  const microphone: boolean[] = [];
  const locks: ScreenLock[] = [];
  let pending = () => Promise.resolve(new ScreenLock());
  const media = {
    metadata: null as MediaMetadataInit | null,
    playbackState: 'none',
    setActionHandler(action: string, handler: () => void) {
      handlers.set(action, handler);
    },
    setMicrophoneActive(active: boolean): Promise<void> | void {
      microphone.push(active);
      return Promise.resolve();
    },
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
  const put = (visible: boolean) => {
    page.hidden = !visible;
    page.visibilityState = visible ? 'visible' : 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
  };
  return {
    session,
    media,
    handlers,
    microphone,
    locks,
    navigator,
    put,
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
  let clock = 0;
  const mobile = new MobileCall(
    f.window,
    (event, detail) => events.push(event + ' ' + detail),
    undefined,
    () => clock,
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
  expect(f.microphone).toEqual([true]);

  mobile.output(true);
  mobile.mute(true);
  expect(f.media.metadata?.artist).toBe('Speaking');
  expect(f.media.playbackState).toBe('playing');
  expect(f.microphone).toEqual([true, false]);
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
  clock = 5000;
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
  mobile.update({ phase: 'ending', status: 'ended' });
  expect(f.session.type).toBe('play-and-record');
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
  // The granted capture starts switched on.
  let on = true;
  let tapping = false;
  const tap = (action: () => void) => {
    tapping = true;
    action();
    tapping = false;
  };
  // Safari switches the microphone off at any time, but on only in a tap on a visible page.
  f.media.setMicrophoneActive = (active) => {
    if (active && (!tapping || f.view.document.hidden))
      return Promise.reject(new DOMException('No user gesture', 'InvalidStateError'));
    on = active;
    return Promise.resolve();
  };
  const mobile = new MobileCall(f.window, () => {}, undefined);
  mobile.begin({ finish() {}, toggleMute() {} });
  mobile.update(ready);
  for (const visible of [true, false]) {
    f.put(visible);
    mobile.update({ phase: 'reconnecting', status: 'lost' });
    expect(on).toBe(true);
    mobile.update(ready);
    await Bun.sleep(0);
    expect(on).toBe(true);
  }
  f.put(true);
  tap(() => mobile.mute(true));
  expect(on).toBe(false);
  mobile.update({ phase: 'reconnecting', status: 'lost' });
  mobile.update(ready);
  expect(on).toBe(false);
  tap(() => mobile.mute(false));
  expect(on).toBe(true);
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
    mobile.update({ phase: 'ending', status: 'ended' });
    expect(f.session.type).toBe('play-and-record');
    mobile.update({ phase: 'idle', status: 'ended' });

    expect(f.microphone).toEqual([true, false]);
    expect(f.session.type).toBe('auto');
    expect(f.handlers.get('hangup')).toBeNull();
    expect(f.handlers.get('togglemicrophone')).toBeNull();
    expect(f.media.metadata).toBeNull();
    expect(f.media.playbackState).toBe('none');
    expect(f.locks[0]!.released).toBe(true);
  },
);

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
    audioInterrupted: () => interrupted,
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
  expect(last.audioInterrupted).toBe(true);
  expect(attempts).toBe(0);
  f.handlers.get('togglemicrophone')?.();
  expect(last.muted).toBe(true);
  call.resumeAudio!();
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

test('unmuting resumes the microphone without Resume audio while the system restores the audio', async () => {
  const f = phone();
  let clock = 0;
  const mobile = new MobileCall(
    f.window,
    () => {},
    undefined,
    () => clock,
  );
  f.media.setMicrophoneActive = (active: boolean) => {
    f.microphone.push(active);
    // iOS interrupts the session at once when the microphone is switched off.
    if (!active) f.session.state = 'interrupted';
    return Promise.resolve();
  };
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
      return Promise.resolve();
    },
    stopPlayback() {},
    audioDiagnostics: () => 'audio.paused=false, context.state=running',
  });
  const trace = new CallDiagnostics(() => 'Home Screen app / test browser');
  trace.start();
  const states: CallState[] = [];
  const call = createCall((state) => states.push(state), factory, {
    mobile,
    record: trace.record,
    settleMs: 10,
  });
  call.watch!();
  call.start(() => Promise.resolve());
  await Bun.sleep(0);
  call.mute(true);
  f.session.dispatchEvent(new Event('statechange'));
  await Bun.sleep(0);
  expect(states.at(-1)).toEqual({ phase: 'active', status: 'active', muted: true });
  call.mute(false);
  f.session.dispatchEvent(new Event('statechange'));
  await Bun.sleep(0);
  expect(f.microphone).toEqual([true, false, true]);
  expect(states.at(-1)).toEqual({ phase: 'active', status: 'active' });
  // The system restores the track and the session while the call settles.
  f.session.state = 'active';
  f.session.dispatchEvent(new Event('statechange'));
  clock = 5000;
  await Bun.sleep(20);
  expect(f.microphone).toEqual([true, false, true]);
  expect(states.some((state) => state.audioInterrupted)).toBe(false);
  const log = trace.snapshot();
  expect(log).toContain(
    'microphone mute: muted=true, audio.paused=false, context.state=running, audioSession.state=interrupted',
  );
  expect(log).toContain('microphone mute: muted=false');
  call.finish();
});

test('an interruption that outlasts unmuting still offers Resume audio', async () => {
  const f = phone();
  let clock = 0;
  const mobile = new MobileCall(
    f.window,
    () => {},
    undefined,
    () => clock,
  );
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
      return Promise.resolve();
    },
    stopPlayback() {},
  });
  let last: CallState = { phase, status: '' };
  const call = createCall((state) => (last = state), factory, { mobile, settleMs: 10 });
  call.watch!();
  call.start(() => Promise.resolve());
  call.mute(true);
  call.mute(false);
  f.session.state = 'interrupted';
  f.session.dispatchEvent(new Event('statechange'));
  expect(last.audioInterrupted).toBeUndefined();
  clock = 5000;
  await Bun.sleep(20);
  expect(last.audioInterrupted).toBe(true);
  call.finish();
});
