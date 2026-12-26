import { expect, test } from 'bun:test';
import fc from 'fast-check';
import { Resampler, SampleRing } from '../../apps/web';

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
        },
      ),
      { numRuns: 8, seed: 1178 },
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
test('ring preserves ordering through wraparound and refuses overflow without changing content', () => {
  const ring = new SampleRing(3);
  expect(ring.take()).toBeUndefined();
  expect(ring.push(new Float32Array([1, 2, 3]))).toBe(true);
  expect(ring.take()).toBe(1);
  expect(ring.push(new Float32Array([4, 5]))).toBe(false);
  expect(ring.push(new Float32Array([4]))).toBe(true);
  expect([ring.take(), ring.take(), ring.take()]).toEqual([2, 3, 4]);
  expect(ring.size).toBe(0);
});
