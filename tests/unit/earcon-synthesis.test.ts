import { expect, test } from 'bun:test';
import { callEarcon, duration } from '../../scripts/earcon-synthesis';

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
