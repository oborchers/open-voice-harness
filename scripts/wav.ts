import { rate, type Stereo } from './earcon-synthesis';

/** 16-bit stereo PCM WAV at the reference rate. */
export function wav(audio: Stereo): Uint8Array {
  const count = audio[0].length;
  const bytes = new Uint8Array(44 + count * 4);
  const view = new DataView(bytes.buffer);
  const label = (offset: number, value: string) =>
    bytes.set(new TextEncoder().encode(value), offset);
  label(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, count * 4, true);
  for (let frame = 0; frame < count; frame++) {
    for (let channel = 0; channel < 2; channel++) {
      const sample = audio[channel]![frame]!;
      if (Math.abs(sample) > 1) throw new Error('Unmastered signal clipped');
      view.setInt16(44 + frame * 4 + channel * 2, Math.round(sample * 32767), true);
    }
  }
  return bytes;
}
