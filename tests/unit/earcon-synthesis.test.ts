import { expect, test } from 'bun:test';
import { callEarcon, doneSound, duration } from '../../scripts/earcon-synthesis';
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
  const [left, right] = doneSound(16000);
  const peak = (samples: Float64Array) =>
    samples.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0);
  expect(Math.max(peak(left), peak(right))).toBeCloseTo(0.1, 6);
  expect(peak(left.subarray(left.length - 1600)) / peak(left)).toBeLessThan(0.001);
  expect(doneSound(16000)[0]).toEqual(left);
});
