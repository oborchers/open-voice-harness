import { expect, test } from 'bun:test';
import type { BrowserDiagnostic } from '@ovh/core/contracts';
import { Earcons } from '../../apps/web/platform/earcons';
import { virtualTime } from './time';

function fixture() {
  const events: Omit<BrowserDiagnostic, 'at'>[] = [];
  const sources: { onended: (() => void) | null }[] = [];
  const time = virtualTime();
  const context = {
    state: 'running',
    currentTime: 0,
    destination: {},
    decodeAudioData: () => Promise.resolve({ duration: 0.1 } as AudioBuffer),
    createBufferSource() {
      const source = {
        buffer: null,
        onended: null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
      sources.push(source);
      return source;
    },
  };
  const earcons = new Earcons(
    context as unknown as AudioContext,
    () => Promise.resolve(new ArrayBuffer(1)),
    time.scheduler,
    (event) => events.push(event),
  );
  return { context, events, sources, time, earcons };
}

test('earcon diagnostics distinguish disabled, missing buffer and interrupted context', async () => {
  const f = fixture();
  await f.earcons.play('ended');
  await f.earcons.configure(true, {});
  await f.earcons.play('ended');
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  f.context.state = 'interrupted';
  await f.earcons.play('ended');
  expect(
    f.events.filter((event) => event.outcome === 'skipped').map((event) => event.reason),
  ).toEqual(['disabled', 'buffer_missing', 'context_not_running']);
  expect(f.events.at(-1)).toMatchObject({ name: 'ended', audioState: 'interrupted' });
  expect(f.sources).toHaveLength(0);
});

test('earcons report scheduling, natural completion and timeout without claiming hearing', async () => {
  const f = fixture();
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  const natural = f.earcons.play('ended');
  f.sources[0]!.onended!();
  await natural;
  const interrupted = f.earcons.play('ended');
  f.time.advance(600);
  await interrupted;
  expect(f.events.map((event) => event.outcome)).toEqual([
    'loaded',
    'started',
    'ended',
    'started',
    'timed_out',
  ]);
});
