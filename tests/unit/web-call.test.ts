import { expect, test } from 'bun:test';
import { createCall } from '../../apps/web/platform/call';
import type { ClientFactory } from '../../apps/web/platform/call';
import { ApiError } from '../../apps/web/platform/api';
import { endNotice } from '../../apps/web/state/call';
import type { CallState, Phase } from '../../apps/web/state/call';

test('a call selects its conversation once, only from idle, after the client prepares', async () => {
  const log: string[] = [];
  const states: CallState[] = [];
  let phase: Phase = 'idle';
  let microphone = Promise.resolve();
  const factory: ClientFactory = (status, claim) => ({
    get phase() {
      return phase;
    },
    async start() {
      phase = 'starting';
      log.push('start');
      const select = claim();
      await select(microphone);
      status('ready');
    },
    stopPlayback: () => void log.push('stop'),
    mute: (muted) => void log.push(`mute ${muted}`),
    finish: () => {
      phase = 'idle';
      return Promise.resolve(void log.push('finish'));
    },
  });
  const call = createCall((state) => states.push(state), factory);
  call.start(() => Promise.resolve(void log.push('select')));
  call.start(() => Promise.resolve(void log.push('second')));
  await Bun.sleep(0);
  call.stopPlayback();
  call.mute(true);
  call.finish();
  expect(log).toEqual(['start', 'select', 'stop', 'mute true', 'finish']);
  expect(states).toEqual([
    { phase: 'starting', status: 'ready' },
    { phase: 'starting', status: 'ready', muted: true },
  ]);

  // A start that is ended while the microphone is still being asked for selects nothing,
  // and its late permission must not run the selection of the next start.
  const gates: (() => void)[] = [];
  const gate = () => new Promise<void>((resolve) => gates.push(resolve));
  log.length = 0;
  microphone = gate();
  call.start(() => Promise.resolve(void log.push('cancelled')));
  call.finish();
  microphone = gate();
  call.start(() => Promise.resolve(void log.push('next')));
  gates[0]!();
  await Bun.sleep(0);
  expect(log).toEqual(['start', 'finish', 'start']);
  gates[1]!();
  await Bun.sleep(0);
  expect(log.at(-1)).toBe('next');
});

test('a key the server asks for presses the same keys as the person', () => {
  const log: string[] = [];
  const states: CallState[] = [];
  let key!: Parameters<ClientFactory>[2]['key'];
  const factory: ClientFactory = (_status, _claim, effects) => {
    key = effects.key;
    return {
      phase: 'active',
      start: () => Promise.resolve(),
      stopPlayback: () => {},
      mute: (muted) => void log.push(`mute ${muted}`),
      setSound: (off) => void log.push(`sound off ${off}`),
      finish: () => Promise.resolve(),
    };
  };
  createCall((state) => states.push(state), factory);
  key('microphone_off');
  key('sound_off');
  key('sound_on');
  expect(log).toEqual(['mute true', 'sound off true', 'sound off false']);
  expect(states.at(-1)).toEqual({ phase: 'active', status: '', muted: true });
});

test.each([
  [new DOMException('Denied', 'NotAllowedError'), 'microphone_blocked', 'Allow it in your browser'],
  [new DOMException('Missing', 'NotFoundError'), 'microphone_missing', 'Connect a microphone'],
  [
    new ApiError(503, undefined, 'setup_required'),
    'setup_required',
    'Reload this page to open setup',
  ],
  [new Error('Other failure'), 'audio_start_failed', 'Check microphone access'],
] as const)(
  'reports an actionable call start failure for %s',
  async (error, expected, nextStep) => {
    const states: CallState[] = [];
    const call = createCall(
      (state) => states.push(state),
      () => ({
        phase: 'idle',
        start: () => Promise.reject(error),
        mute() {},
        finish: () => Promise.resolve(),
        stopPlayback() {},
      }),
    );
    call.start(() => Promise.resolve());
    await Bun.sleep(0);
    expect(states.at(-1)).toEqual({ phase: 'idle', status: expected });
    expect(endNotice(states.at(-1)!)).toContain(nextStep);
  },
);

test('a reload leaves the call recoverable and the next page resumes it once', () => {
  const log: string[] = [];
  let phase: Phase = 'active';
  const factory: ClientFactory = (_status, claim) => ({
    get phase() {
      return phase;
    },
    start(_exchanged, token) {
      phase = 'starting';
      log.push(token ? `resume ${token}` : 'start');
      void claim()(Promise.resolve());
      return Promise.resolve();
    },
    leave() {
      phase = 'idle';
      log.push('leave');
      return Promise.resolve();
    },
    stopPlayback() {},
    mute() {},
    finish() {
      phase = 'idle';
      log.push('finish');
      return Promise.resolve();
    },
  });
  const call = createCall(() => {}, factory);
  call.leave?.();
  expect(log).toEqual(['leave']);
  call.restore?.('token');
  call.restore?.('token');
  expect(log).toEqual(['leave', 'resume token']);
  call.finish();
  expect(log.at(-1)).toBe('finish');
});
