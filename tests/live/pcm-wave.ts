/** A 24 kHz mono PCM16 WAV of the samples. */
export function waveOf(samples: Int16Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const label = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  label(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  for (const [offset, value] of [
    [16, 16],
    [24, 24000],
    [28, 48000],
  ] as const)
    view.setUint32(offset, value, true);
  for (const [offset, value] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ] as const)
    view.setUint16(offset, value, true);
  label(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true));
  return bytes;
}

export async function pcmWave(path: string): Promise<Int16Array> {
  const bytes = await Bun.file(path).bytes();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const label = (offset: number) => new TextDecoder().decode(bytes.subarray(offset, offset + 4));
  if (bytes.length < 44 || label(0) !== 'RIFF' || label(8) !== 'WAVE')
    throw new Error('Expected PCM WAV');
  let valid = false;
  let audio: Int16Array | undefined;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + size > bytes.length) throw new Error('Truncated WAV chunk');
    if (label(offset) === 'fmt ')
      valid =
        size >= 16 &&
        view.getUint16(body, true) === 1 &&
        view.getUint16(body + 2, true) === 1 &&
        view.getUint32(body + 4, true) === 24000 &&
        view.getUint16(body + 14, true) === 16;
    if (label(offset) === 'data')
      audio = Int16Array.from({ length: Math.floor(size / 2) }, (_, i) =>
        view.getInt16(body + i * 2, true),
      );
    offset = body + size + (size % 2);
  }
  if (!valid || !audio?.length) throw new Error('Expected 24 kHz mono PCM16 WAV');
  return audio;
}
