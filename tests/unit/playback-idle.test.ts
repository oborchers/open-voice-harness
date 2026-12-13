import { expect, test } from 'bun:test';
import { decodeAudio } from '@ovh/core/contracts';
import { gptLiveCapabilities } from '@ovh/live';
import { Player } from '../../apps/web/audio/player';
import { fixture } from './relay.test';

test('continuous 100 ms provider PCM drains a stall backlog, closes on quiet output and wakes', () => {
  const f = fixture(
    { idle: { policy: 'auto', closeAfterSeconds: 15 } },
    undefined,
    gptLiveCapabilities,
  );
  const c = f.client();
  const presence = () => f.relay.voiceStatus;
  expect(presence()).toEqual({ active: false, state: 'inactive' });
  f.hello(c);
  const attached = presence();
  expect(attached).toEqual({ active: true, state: 'ready', active_since: f.time.clock.now() });
  const player = new Player(24000);
  player.configure(1, 1, 1);
  let segment = 0;
  let cursor = c.sent.length;
  const output = [new Float32Array(240)];
  // Live sends continuous timeline PCM, even after the last spoken word.
  // Release a 900 ms network stall in one burst, then continue at real time.
  for (let ms = 0; ms < 23000; ms += 10) {
    if (ms % 100 === 0 && f.live.accepts(1)) {
      const samples = Int16Array.from({ length: 2400 }, (_, i) =>
        ms < 2000 ? Math.round(3000 * Math.sin((2 * Math.PI * 220 * i) / 24000)) : 0,
      );
      f.emit({
        type: 'audio',
        providerGen: 1,
        segment,
        position: segment++ * 2400,
        audio: Buffer.from(samples.buffer).toString('base64'),
        attribution: 'unknown',
      });
    }
    if (ms < 2000 || ms >= 2900) {
      for (const data of c.sent.slice(cursor))
        if (typeof data !== 'string') player.receive(decodeAudio(data), ms);
      cursor = c.sent.length;
    }
    player.render(output, ms * 24);
    if (ms === 4000) {
      expect(player.queuedSamples).toBeLessThanOrEqual(24000 * 0.24);
      expect(player.metrics.discarded).toBeGreaterThan(0);
      expect(player.metrics.rendered + player.metrics.discarded + player.queuedSamples).toBe(
        player.metrics.received,
      );
    }
    if (ms % 1000 === 0) {
      const generations = { clientGen: 1, providerGen: 1, playbackEpoch: 1 };
      f.relay.receive(
        c.link,
        JSON.stringify({
          type: 'diagnostic',
          ...generations,
          time: ms,
          queueSamples: player.queuedSamples,
        }),
      );
      f.relay.receive(
        c.link,
        JSON.stringify({ type: 'media_output', ...generations, time: ms, playing: player.playing }),
      );
    }
    f.time.advance(10);
  }
  expect(f.live.accepts(1)).toBe(false);
  expect(c.closes).toBe(0);
  expect(c.controls().at(-1)).toMatchObject({
    type: 'connection',
    reason: 'power',
    power: 'closed',
    providerGen: 1,
  });
  expect(f.store.events(0).some((event) => event.type === 'idle.closed')).toBe(true);
  expect(presence()).toEqual({ ...attached, state: 'idle' });
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'power',
      state: 'wake',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
    }),
  );
  expect(f.inputs).toHaveLength(2);
  expect(f.store.events(0).some((event) => event.type === 'idle.waking')).toBe(true);
  expect(f.store.events(0).some((event) => event.type === 'idle.active')).toBe(true);
  f.relay.detach(c.link);
  expect(f.state().state).toBe('client_away');
  expect(presence()).toEqual({ active: false, state: 'inactive' });
  f.time.advance(50);
  f.hello(f.client(), {
    resumeToken: c.controls().find((frame) => frame.type === 'welcome')?.resumeToken,
  });
  expect(presence()).toEqual({ active: true, state: 'ready', active_since: f.time.clock.now() });
  f.done();
});
