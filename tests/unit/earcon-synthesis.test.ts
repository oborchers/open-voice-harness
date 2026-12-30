import { expect, test } from 'bun:test';
import { callEarcon, duration, earcon } from '../../scripts/earcon-synthesis';
import { workingSound } from '../../scripts/working-synthesis';

test('original stereo synthesis is reproducible and leaves the room to decay naturally', () => {
  const sampleRate = 16000;
  const hashes: string[] = [];
  for (const ending of [false, true]) {
    const channels = callEarcon(ending, sampleRate);
    for (const channel of channels) {
      expect(channel.length).toBe(Math.round(sampleRate * duration));
      let peak = 0;
      let tail = 0;
      let finite = true;
      for (let frame = 0; frame < channel.length; frame++) {
        finite &&= Number.isFinite(channel[frame]);
        const value = Math.abs(channel[frame]!);
        peak = Math.max(peak, value);
        if (frame >= channel.length - sampleRate / 10) tail = Math.max(tail, value);
      }
      expect(finite).toBe(true);
      expect(peak).toBeGreaterThan(0);
      expect(peak).toBeLessThan(1);
      expect(tail / peak).toBeLessThan(0.001);
    }
    const hash = (audio: [Float64Array, Float64Array]) =>
      new Bun.CryptoHasher('sha256').update(audio[0]).update(audio[1]).digest('hex');
    hashes.push(hash(channels));
    expect(hash(callEarcon(ending, sampleRate))).toBe(hashes.at(-1)!);
  }
  expect(hashes[0]).not.toBe(hashes[1]);
});

test('the working tone is reproducible, far below the call sounds and ends in silence', () => {
  const peak = (samples: Float64Array) =>
    samples.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0);
  for (const name of ['drop', 'wood-low', 'wood-deep'] as const) {
    const [left, right] = workingSound(name, 16000);
    expect(left.length).toBe(Math.round(16000 * duration));
    expect(Math.max(peak(left), peak(right))).toBeLessThan(0.04);
    expect(peak(left)).toBeGreaterThan(0);
    expect(peak(left.subarray(left.length - 1600)) / peak(left)).toBeLessThan(0.001);
    expect(workingSound(name, 16000)[0]).toEqual(left);
  }
});

test('the done sound is reproducible, peaks at -20 dBFS and ends in silence', () => {
  const [left, right] = earcon('done', 16000);
  const peak = (samples: Float64Array) =>
    samples.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0);
  expect(Math.max(peak(left), peak(right))).toBeCloseTo(0.1, 6);
  // The shorter confirmation fades to silence in its last 50 ms.
  expect(peak(left.subarray(-800)) / peak(left)).toBeLessThan(0.001);
  expect(earcon('done', 16000)[0]).toEqual(left);
});

// Measure the strongest note in the 60 ms starting 10 ms after each onset.
function level(samples: Float64Array, startMs: number, hz: number) {
  let real = 0;
  let imaginary = 0;
  for (let i = 0; i < 960; i++) {
    const angle = (2 * Math.PI * hz * i) / 16000;
    const value = samples[(startMs + 10) * 16 + i]!;
    real += value * Math.cos(angle);
    imaginary += value * Math.sin(angle);
  }
  return Math.hypot(real, imaginary);
}

const signals = [
  [
    'dialing',
    2000,
    -14,
    [
      [0, 440],
      [140, 440],
      [280, 440],
      [420, 440],
    ],
  ],
  [
    'lost',
    1800,
    -11,
    [
      [0, 740],
      [115, 554],
      [305, 392],
    ],
  ],
  [
    'restored',
    1700,
    -9,
    [
      [0, 392],
      [85, 440],
      [170, 554],
      [340, 587],
    ],
  ],
  [
    'standby',
    1250,
    -14,
    [
      [0, 370],
      [145, 294],
      [320, 294],
    ],
  ],
  [
    'wake',
    1150,
    -14,
    [
      [0, 294],
      [158, 440],
    ],
  ],
  [
    'done',
    680,
    -20,
    [
      [0, 440],
      [90, 587],
    ],
  ],
] as const;

for (const [name, ms, peakDb, notes] of signals) {
  test(`${name} has the expected pitches, duration, peak and silent boundaries`, () => {
    const channels = earcon(name, 16000);
    let peak = 0;
    for (const samples of channels) {
      expect(samples.length).toBe(ms * 16);
      expect(Math.abs(samples[0]!)).toBe(0);
      expect(Math.abs(samples.at(-1)!)).toBe(0);
      for (const value of samples) peak = Math.max(peak, Math.abs(value));
    }
    expect(20 * Math.log10(peak)).toBeCloseTo(peakDb, 4);
    for (const [start, hz] of notes) {
      const levels = [220, 277, 294, 370, 392, 440, 554, 587, 740].map((f) =>
        level(channels[0], start, f),
      );
      expect(level(channels[0], start, hz)).toBe(Math.max(...levels));
    }
  });
}
