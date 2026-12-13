import { expect, test } from 'bun:test';
import { createCall } from '../../apps/web/platform/call';
import type { ClientFactory } from '../../apps/web/platform/call';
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
      await microphone;
      await select();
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
