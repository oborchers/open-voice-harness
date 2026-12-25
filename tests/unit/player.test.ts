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
  Float32Array.from({ length: 2048 }, (_, i) => Math.sin((i * 2 * Math.PI * hz) / rate));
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
    const sampler = new Resampler(from!, to!);
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 15 }),
        (chunks) => {
          sampler.reset();
          const output: number[] = [];
          let position = 0;
          for (let i = 0; position < input.length; i++) {
            const size = i === 0 ? 128 : i === 1 ? 480 : chunks[i % chunks.length]!;
            output.push(...sampler.convert(input.subarray(position, position + size)));
            position += size;
          }
          expect(output).toEqual(Array.from(whole));
        },
      ),
      { numRuns: 8, seed: 1178 },
    );
    sampler.reset();
    expect(sampler.convert(input)).toEqual(whole);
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
  expect(out[0]![0]).toBeGreaterThan(0);
  expect(out[0]![119]).toBe(0);
  expect(out[0]!.slice(119).every((n) => n === 0)).toBe(true);
  expect(p.playing).toBe(false);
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
  p.confirmSpeech(10);
  expect(p.render(channels(), 256)).toBeUndefined();
  p.configure(1, 1, 0);
  p.receive(packet(4800), 0);
  p.render(channels(), 0);
  p.render([], 4000);
  p.speech(true, 160);
  p.confirmSpeech(160);
  expect(p.render([], 4001)).toBeUndefined();
  p.render(channels(), 4128);
  p.speech(true, 170, 'wake');
  p.confirmSpeech(170);
  expect(p.render(channels(), 4256)).toBeUndefined();
  p.speech(true, 180);
  expect(p.render(channels(), 4384)).toBeUndefined();
  p.confirmSpeech(185);
  expect(p.render(channels(), 4512)?.epoch).toBe(1);
});
test('asynchronous speech notification arms on the worklet render clock even with an older timestamp', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(), 2400);
  p.speech(true, 50);
  p.confirmSpeech(50);
  const out = channels();
  const stopped = p.render(out, 2528);
  expect(stopped).toMatchObject({ epoch: 1, requestedFrame: 1200, flushFrame: 2528 });
  expect(out[0]![0]).toBeLessThan(0.25);
  expect(out[0]![119]).toBe(0);
  expect(p.playing).toBe(false);
});
test('PCM never stops on local speech alone and stops immediately when confirmation is off', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(), 0);
  p.speech(true, 0);
  expect(p.render(channels(), 240000)).toBeUndefined();
  const local = new Player(24000, { stopConfirmation: 'none' });
  local.configure(1, 1, 0);
  local.receive(packet(4800), 0);
  local.render(channels(), 0);
  local.speech(true, 5);
  expect(local.render(channels(), 128)).toMatchObject({ speechEvidence: 'local' });
});
test('interruption release requires local speech end and 200 ms quiet provider audio', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(), 0);
  p.speech(true, 6);
  p.confirmSpeech(6);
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
test('growing the queue preserves excess packets and missing ranges without repeating duplicates', () => {
  const p = player();
  expect(p.receive(packet(24000), 0)).toBe(true);
  expect(p.receive(packet(24000), 0)).toBe(false);
  expect(p.receive(packet(24000, 24000), 0)).toBe(true);
  expect(p.receive(packet(2400, 48000), 0)).toBe(true);
  expect(p.metrics.discarded).toBe(0);
  expect(p.queuedSamples).toBe(50400);
  p.configure(1, 1, 2);
  const later = packet(2400, 1000);
  later.header.playbackEpoch = 2;
  p.receive(later, 0);
  later.header.position += 3000;
  p.receive(later, 0);
  expect(p.metrics.missing).toBe(600);
  expect(() => new Player(24000, { minMs: 200, startupMs: 120 })).toThrow('targets');
});
test.each([
  { provider: 'Gemini Live', packetsPerArrival: 10, leadPackets: 4, peakQueue: 33600 },
  { provider: 'GPT-Live', packetsPerArrival: 1, leadPackets: 0, peakQueue: 4800 },
])(
  '$provider on-time playback follows the render schedule regardless of queue depth',
  ({ packetsPerArrival, leadPackets, peakQueue }) => {
    const p = player();
    const out = channels(240);
    let peak = 0;
    let position = 0;
    for (let ms = 0; ms < 8000; ms += 10) {
      if (ms % (100 * packetsPerArrival) === 0) {
        const count = packetsPerArrival + (ms === 0 ? leadPackets : 0);
        for (let i = 0; i < count; i++) {
          const audio = packet(2400, position, position % 9600 === 0 ? 0 : 8192);
          audio.header.relayReceivedAtMs = 1800000000000 + ms;
          p.receive(audio, ms);
          position += 2400;
        }
        peak = Math.max(peak, p.queuedSamples);
      }
      p.render(out, ms * 24);
      expect(p.renderDelayMs).toBe(0);
    }
    expect(peak).toBe(peakQueue);
    expect(p.metrics.underruns).toBe(0);
    expect(p.progress().quietTrimmed).toBe(0);
    expect(p.metrics.rendered).toBeGreaterThan(180000);
    p.render(out, 8700 * 24);
    expect(p.renderDelayMs).toBeGreaterThan(500);
  },
);
test('audio that was ready during a render stall stays late until the queue drains', () => {
  const p = player();
  p.receive(packet(4800), 0);
  p.render(channels(2400), 0);
  p.render([], 14400);
  expect(p.renderDelayMs).toBe(500);
  expect(p.queuedSamples).toBe(2400);
  p.receive(packet(2400, 4800), 800);
  p.render(channels(2400), 19200);
  expect(p.renderDelayMs).toBe(700);
  p.render(channels(2400), 21600);
  expect(p.renderDelayMs).toBe(700);
  p.render(channels(2400), 24000);
  expect(p.renderDelayMs).toBe(0);
  p.receive(packet(4800, 7200), 3000);
  p.render(channels(2400), 72000);
  expect(p.renderDelayMs).toBe(0);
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

test('rendered quiet needs 600 ms, preserves low-level tails and follows profile thresholds', () => {
  const p = player();
  p.receive(packet(2400, 0, 80), 0); // -52 dBFS, a quiet tail above the -60 dBFS floor.
  p.render(channels(2400), 2880);
  expect(p.playing).toBe(true);
  for (let i = 0; i < 5; i++) p.render(channels(2400), 5280 + i * 2400);
  expect(p.playing).toBe(true); // A 500 ms sentence pause is still output.
  p.receive(packet(2400, 2400, 80), 700);
  p.render(channels(2400), 20000);
  expect(p.playing).toBe(true);
  for (let i = 0; i < 7; i++) p.render(channels(2400), 22400 + i * 2400);
  expect(p.playing).toBe(false);
  const custom = new Player(24000, { outputSilenceRms: 0.0001, outputSilenceMs: 1000 });
  custom.configure(1, 1, 0);
  custom.receive(packet(4800, 0, 8), 0);
  custom.render(channels(4800), 0);
  expect(custom.playing).toBe(true);
  for (let i = 0; i < 9; i++) custom.render(channels(2400), 4800 + i * 2400);
  expect(custom.playing).toBe(true);
  custom.render(channels(2400), 26400);
  expect(custom.playing).toBe(false);
});

test('quiet catch-up after a render stall skips only silence at either device rate', () => {
  for (const rate of [24000, 48000]) {
    const p = player(rate);
    const speech = packet(2400);
    p.receive(speech, 0);
    p.receive(packet(24000, 2400, 0), 0);
    const out = channels(rate / 10);
    p.render(out, 0);
    expect(p.metrics.discarded).toBe(0);
    expect(p.metrics.rendered).toBeGreaterThan(2300);
    p.render(out, rate * 0.8);
    p.render(out, rate * 0.9);
    expect(p.queuedSamples).toBeLessThanOrEqual(rate * 0.12);
    expect(p.metrics.discarded).toBeGreaterThan(15000);
    expect(p.progress().quietTrimmed).toBe(p.metrics.discarded);
    expect(p.progress().evidence?.uninterrupted).toBe(false);
    expect(p.progress().evidence?.endConfirmed).toBe(false);
    expect(p.metrics.rendered + p.metrics.discarded).toBeLessThanOrEqual(p.metrics.received);
  }
});

test('silence catch-up renders the entire nonzero signal below the activity threshold', () => {
  for (const rate of [24000, 48000]) {
    const p = player(rate);
    let seed = 1151;
    const noise = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.round(((seed / 0x100000000) * 2 - 1) * 0.0015 * 32768);
    };
    const first = packet(24000);
    first.samples = Int16Array.from({ length: 24000 }, noise);
    expect(rms(Float32Array.from(first.samples, (sample) => sample / 32768))).toBeLessThan(0.001);
    expect(first.samples.some((sample) => Math.abs(sample / 32768) > 0.001)).toBe(true);
    p.receive(first, 0);
    const out = channels(rate / 100);
    for (let ms = 0; ms < 3000; ms += 10) {
      if (ms > 0 && ms % 100 === 0) {
        const next = packet(2400, 24000 + (ms / 100 - 1) * 2400);
        next.samples = Int16Array.from({ length: 2400 }, noise);
        p.receive(next, ms);
      }
      p.render(out, (ms * rate) / 1000);
    }
    expect(p.playing).toBe(false);
    expect(p.metrics.discarded).toBe(0);
    expect(p.metrics.rendered).toBe(72000);
    expect(p.queuedSamples).toBeGreaterThan(rate * 0.8);
  }
});

test('quiet block trimming stops before audible content across ring wraparound and retains partial blocks', () => {
  const ring = new SampleRing(1000);
  ring.push(new Float32Array(600));
  for (let i = 0; i < 600; i++) ring.take();
  const quiet = new Float32Array(240);
  ring.push(quiet);
  ring.push(new Float32Array(240).fill(0.003));
  ring.push(quiet);
  expect(ring.trimSilence(720, 240)).toBe(240);
  expect(ring.size).toBe(480);
  expect(ring.take()).toBeCloseTo(0.003);
  expect(ring.trimSilence(480, 240)).toBe(0);
  ring.clear();
  ring.push(quiet);
  expect(ring.trimSilence(239, 240)).toBe(0);
  expect(ring.trimSilence(240, 240)).toBe(240);
  expect(ring.size).toBe(0);
});

test('PCM suspicion attenuates both channels without flushing and confirmed speech still fences output', () => {
  for (const rate of [24000, 48000]) {
    const p = player(rate);
    p.receive(packet(24000), 0);
    p.render(channels(128), 0);
    p.suspect(true, 0);
    const out = channels(128);
    p.render(out, rate / 10);
    expect(out[0]![0]).toBeCloseTo(0.0625);
    expect(out[1]).toEqual(out[0]);
    expect(p.epoch).toBe(0);
    expect(p.metrics.discarded).toBe(0);
    expect(p.playing).toBe(true);
    p.suspect(false, 100);
    p.render(out, rate * 0.8);
    expect(out[0]![0]).toBeCloseTo(0.071875);
    p.speech(true, 800);
    p.confirmSpeech(800);
    expect(p.render(out, rate * 0.81)?.epoch).toBe(1);
    p.render(channels(Math.ceil(rate * 0.005)), rate * 0.82);
    p.render(out, rate * 2);
    expect(out[0]!.every((value) => value === 0)).toBe(true);
    expect(p.playing).toBe(false);
  }
});

test('the player reports ducking for as long as it lowers the output, hold and ramp included', () => {
  const p = player();
  p.receive(packet(24000), 0);
  const out = channels(128);
  p.render(out, 0);
  expect(p.ducked).toBe(false);
  p.suspect(true, 0);
  p.render(out, 2400);
  expect(p.ducked).toBe(true);
  p.suspect(false, 100);
  // Held for 750 ms, then released over one second.
  p.render(out, 24000 * 1.2);
  expect(p.ducked).toBe(true);
  p.render(out, 24000 * 1.8);
  expect(p.ducked).toBe(false);
});

test('PCM device policy removes active attenuation without discarding queued audio and retains hard stops', () => {
  const p = player();
  p.receive(packet(24000), 0);
  p.suspect(true, 0);
  const output = channels();
  p.render(output, 2400);
  expect(output[0]![0]).toBeCloseTo(0.0625);
  const queued = p.queuedSamples;
  p.allowDucking(false);
  p.render(output, 2528);
  expect(output[0]![0]).toBeCloseTo(0.25);
  expect(p.queuedSamples).toBe(queued - 128);
  p.speech(true, 110, 'barge-in');
  p.confirmSpeech(110);
  const stop = p.render(output, 2656);
  expect(stop?.epoch).toBe(1);
  expect(p.queuedSamples).toBe(0);
});

test('silence catch-up can be disabled and resampling renders the tail of a finite burst', () => {
  for (const rate of [24000, 44100, 48000]) {
    const p = new Player(rate, { trimBacklogSilence: false });
    p.configure(1, 1, 0);
    p.receive(packet(24000, 0, 0), 0);
    p.receive(packet(24000, 24000), 0);
    p.receive(packet(24000, 48000, 64), 0);
    for (let frame = 0; frame < rate * 3.1; frame += 128) p.render(channels(), frame);
    expect(p.progress()).toMatchObject({
      samplePosition: 72000,
      received: 72000,
      rendered: 72000,
      missing: 0,
      discarded: 0,
      quietTrimmed: 0,
    });
  }
});

test('sound off plays zeros, counts no rendering and never lets the answer count as heard', () => {
  const p = player();
  p.receive(packet(24000), 0);
  const first = channels(2400);
  p.render(first, 0);
  expect(rms(first[0]!)).toBeGreaterThan(0.1);
  expect(p.progress().evidence?.uninterrupted).toBe(true);
  const renderedBefore = p.metrics.rendered;
  const positionBefore = p.progress().samplePosition;
  p.setSound(true);
  const silent = channels(2400);
  p.render(silent, 2400);
  expect(silent.every((channel) => channel.every((sample) => sample === 0))).toBe(true);
  expect(p.metrics.rendered).toBe(renderedBefore);
  expect(p.progress().samplePosition).toBe(positionBefore);
  expect(p.progress().evidence?.uninterrupted).toBe(false);
  // Turning the sound on again later in the same answer does not undo that.
  p.setSound(false);
  const audible = channels(2400);
  p.render(audible, 4800);
  expect(rms(audible[0]!)).toBeGreaterThan(0.1);
  expect(p.metrics.rendered).toBe(renderedBefore + 2400);
  expect(p.progress().evidence?.uninterrupted).toBe(false);
});
