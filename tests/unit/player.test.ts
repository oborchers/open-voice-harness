import { expect, test } from 'bun:test';
import fc from 'fast-check';
import type { AudioPacket } from '@ovh/core/contracts';
import { Player, CapturePrefix, Resampler, SampleRing } from '../../apps/web';

const packet = (size = 2400, position = 0, value = 8192): AudioPacket => ({
  header: {
    version: 1,
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 0,
    segment: position / 2400,
    position,
    sampleRate: 24000,
    samples: size,
  },
  samples: new Int16Array(size).fill(value),
});
const player = (rate = 24000) => {
  const p = new Player(rate);
  p.configure(1, 1, 0);
  return p;
};
const channels = (size = 128) => [new Float32Array(size), new Float32Array(size)];
const tone = (rate: number, hz: number) =>
  Float32Array.from({ length: rate / 4 }, (_, i) => Math.sin((i * 2 * Math.PI * hz) / rate));
const rms = (values: Float32Array) =>
  Math.sqrt(values.reduce((sum, n) => sum + n * n, 0) / values.length);

test('resampling keeps fractional phase across 128, 480 and arbitrary block boundaries', () => {
  for (const [from, to] of [
    [48000, 24000],
    [44100, 24000],
    [24000, 48000],
    [44100, 16000],
    [24000, 24000],
  ]) {
    const input = tone(from!, 1000);
    const whole = new Resampler(from!, to!).convert(input);
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 15 }),
        (chunks) => {
          const sampler = new Resampler(from!, to!);
          const output: number[] = [];
          let position = 0;
          for (let i = 0; position < input.length; i++) {
            const size = i === 0 ? 128 : i === 1 ? 480 : chunks[i % chunks.length]!;
            output.push(...sampler.convert(input.subarray(position, position + size)));
            position += size;
          }
          expect(output).toEqual(Array.from(whole));
          sampler.reset();
          expect(sampler.convert(input)).toEqual(whole);
        },
      ),
      { numRuns: 8 },
    );
    expect(rms(whole.subarray(100))).toBeGreaterThan(0.69);
  }
  expect(() => new Resampler(0, 24000)).toThrow('rate');
});
test('band-limited conversion rejects out-of-band tones instead of aliasing them into speech', () => {
  for (const [from, to, high] of [
    [48000, 16000, 14000],
    [44100, 24000, 18000],
    [48000, 24000, 18000],
  ]) {
    const output = new Resampler(from!, to!).convert(tone(from!, high!));
    expect(rms(output.subarray(100))).toBeLessThan(0.001);
  }
});
test('capture prefix is bounded, preserves order and remains independent of snapshots', () => {
  const prefix = new CapturePrefix(4);
  prefix.append(new Float32Array([1, 2]));
  expect(prefix.snapshot()).toEqual(new Float32Array([1, 2]));
  prefix.append(new Float32Array([3, 4, 5, 6, 7]));
  const snapshot = prefix.snapshot();
  expect(snapshot).toEqual(new Float32Array([4, 5, 6, 7]));
  snapshot.fill(0);
  expect(prefix.snapshot()[0]).toBe(4);
  expect(() => new CapturePrefix(0)).toThrow('capacity');
});
test('ring preserves ordering through wraparound and refuses overflow without changing content', () => {
  const ring = new SampleRing(3);
  expect(ring.take()).toBeUndefined();
  expect(ring.push(new Float32Array([1, 2, 3]))).toBe(true);
  expect(ring.take()).toBe(1);
  expect(ring.push(new Float32Array([4, 5]))).toBe(false);
  expect(ring.push(new Float32Array([4]))).toBe(true);
  expect([ring.take(), ring.take(), ring.take()]).toEqual([2, 3, 4]);
  ring.clear();
  expect(ring.size).toBe(0);
});
test('player waits at most startup target, mirrors stereo and counts only actual source consumption', () => {
  const p = player();
  const out = channels();
  p.receive(packet(), 0);
  p.render(out, 0);
  expect(out[0]!.every((n) => n === 0)).toBe(true);
  p.render(out, 2880);
  expect(out[0]).toEqual(out[1]);
  expect(out[0]![0]).toBe(0.25);
  expect(p.progress()).toMatchObject({
    received: 2400,
    rendered: 128,
    concealed: 128,
    status: 'uncertain',
  });
  p.render(channels(2400), 3008);
  expect(p.metrics.rendered).toBe(2400);
  expect(p.metrics.underruns).toBe(1);
  expect(p.targetMs).toBe(160);
  const after = channels(256);
  p.render(after, 5408);
  expect(after[0]!.at(-1)).toBe(0);
  expect(p.metrics.rendered).toBe(2400);
  expect(p.metrics.concealed).toBe(512);
});
test('stop flushes at next render block, emits no provider command and fences all stale samples', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(), 0);
  p.stop(64);
  const out = channels();
  const stopped = p.render(out, 128);
  expect(stopped).toMatchObject({ epoch: 1, requestedFrame: 64, flushFrame: 128 });
  expect(out.every((channel) => channel.every((n) => n === 0))).toBe(true);
  expect(p.progress()).toMatchObject({ rendered: 128, discarded: 4672, status: 'interrupted' });
  expect(p.receive(packet(), 10)).toBe(false);
  expect(p.receive({ ...packet(), header: { ...packet().header, clientGen: 0 } }, 10)).toBe(false);
  expect(p.receive({ ...packet(), header: { ...packet().header, providerGen: 0 } }, 10)).toBe(
    false,
  );
  p.render([], 256);
});
test('barge-in arms only on recently rendered audible content, never microphone level or silence', () => {
  const p = player();
  p.receive(packet(4800, 0, 0), 0);
  p.render(channels(), 0);
  p.speech(true, 10);
  expect(p.render(channels(), 256)).toBeUndefined();
  p.configure(1, 1, 0);
  p.receive(packet(4800), 0);
  p.render(channels(), 0);
  p.render([], 4000);
  p.speech(true, 160);
  expect(p.render([], 4001)).toBeUndefined();
  p.render(channels(), 4128);
  p.speech(true, 170, 'wake');
  expect(p.render(channels(), 4256)).toBeUndefined();
  p.speech(true, 160);
  expect(p.render(channels(), 4384)?.epoch).toBe(1);
});
test('asynchronous speech notification arms on the worklet render clock even with an older timestamp', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(), 2400);
  p.speech(true, 50);
  const out = channels();
  const stopped = p.render(out, 2528);
  expect(stopped).toMatchObject({ epoch: 1, requestedFrame: 1200, flushFrame: 2528 });
  expect(out.every((channel) => channel.every((sample) => sample === 0))).toBe(true);
});
test('interruption release requires local speech end and 200 ms quiet provider audio', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(), 0);
  p.speech(true, 6);
  p.render(channels(), 256);
  const audio = (position: number, value = 0) => {
    const a = packet(2400, position, value);
    a.header.playbackEpoch = 1;
    return a;
  };
  expect(p.receive(audio(4800), 20)).toBe(false);
  p.speech(false, 30);
  expect(p.receive(audio(7200), 30)).toBe(false);
  expect(p.receive(audio(9600, 8192), 40)).toBe(false);
  expect(p.receive(audio(12000), 50)).toBe(false);
  expect(p.receive(audio(14400), 60)).toBe(true);
  expect(p.progress().status).toBe('uncertain');
});
test('startup reserve absorbs 50 ms jitter while 150 and 350 ms stalls cause distinct concealment', () => {
  const cases = [
    { gap: 50, rendered: 21600, concealed: 2400, underruns: 0 },
    { gap: 150, rendered: 18000, concealed: 6000, underruns: 1 },
    { gap: 350, rendered: 13200, concealed: 10800, underruns: 1 },
  ];
  for (const expected of cases) {
    const p = player();
    const out = channels(24);
    // 100 ms packets. Startup establishes reserve before a stall after packet three.
    const arrivals = Array.from({ length: 12 }, (_, i) => i * 100 + (i >= 3 ? expected.gap : 0));
    for (let ms = 0; ms < 1000; ms++) {
      const index = arrivals.indexOf(ms);
      if (index >= 0) p.receive(packet(2400, index * 2400), ms);
      p.render(out, ms * 24);
    }
    expect(p.metrics.rendered).toBe(expected.rendered);
    expect(p.metrics.concealed).toBe(expected.concealed);
    expect(p.metrics.underruns).toBe(expected.underruns);
    expect(p.metrics.rebufferings).toBe(expected.underruns);
    expect(p.progress().status).toBe('uncertain');
  }
});
test('backlog and missing ranges are visible, duplicates and over-capacity packets cannot repeat speech', () => {
  const p = player();
  expect(p.receive(packet(24000), 0)).toBe(true);
  expect(p.metrics.backlogFaults).toBe(1);
  expect(p.receive(packet(24000), 0)).toBe(false);
  expect(p.receive(packet(24000, 24000), 0)).toBe(true);
  expect(p.receive(packet(2400, 48000), 0)).toBe(false);
  expect(p.metrics.discarded).toBe(2400);
  expect(p.metrics.backlogFaults).toBe(3);
  p.configure(1, 1, 2);
  const later = packet(2400, 1000);
  later.header.playbackEpoch = 2;
  p.receive(later, 0);
  later.header.position += 3000;
  p.receive(later, 0);
  expect(p.metrics.missing).toBe(600);
  expect(() => new Player(24000, { minMs: 200, startupMs: 120 })).toThrow('targets');
});
test('device-rate render accounting does not mistake 48 kHz samples for 24 kHz source content', () => {
  const p = player(48000);
  p.receive(packet(4800), 0);
  const out = channels(480);
  p.render(out, 0);
  expect(p.metrics.rendered).toBe(240);
  expect(out[0]).toEqual(out[1]);
});
test('adaptive buffer reduces only after ten clean seconds and stays inside profile bounds', () => {
  const p = player();
  const out = channels(2400);
  p.receive(packet(14400), 0);
  for (let ms = 0; ms < 80000; ms += 100) {
    if (ms > 0) p.receive(packet(2400, 14400 + (ms / 100 - 1) * 2400), ms);
    p.render(out, ms * 24);
  }
  expect(p.targetMs).toBe(60);
  expect(p.metrics.underruns).toBe(0);
  p.render(channels(24000), 80000 * 24);
  for (let i = 0; i < 10; i++) {
    const position = 14400 + 799 * 2400 + i * 2400;
    p.receive(packet(2400, position), 81000 + i * 1000);
    p.render(channels(4800), (82000 + i * 1000) * 24);
  }
  expect(p.targetMs).toBe(240);
});
