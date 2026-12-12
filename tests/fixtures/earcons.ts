export function earconWav(metadata = false): Uint8Array<ArrayBuffer> {
  const extra = metadata ? 10 : 0;
  const bytes = new Uint8Array(48 + extra);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  tag(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  if (metadata) { tag(36, 'JUNK'); view.setUint32(40, 1, true); }
  tag(36 + extra, 'data'); view.setUint32(40 + extra, 4, true);
  view.setInt16(44 + extra, 100, true); view.setInt16(46 + extra, -100, true);
  return bytes;
}

export function invalidEarconWavs(): Uint8Array[] {
  const mutations: [number, number, boolean][] = [
    [0, 0, true], [8, 0, true], [4, 2000, true], [16, 2000, true], [16, 12, true],
    [20, 3, false], [22, 3, false], [24, 7999, true], [24, 96001, true],
    [34, 8, false], [32, 4, false], [28, 1, true], [40, 0, true], [40, 3, true],
    [12, 0, true], [36, 0, true],
  ];
  return [new Uint8Array(1), ...mutations.map(([offset, value, wide]) => {
    const bytes = earconWav(); const view = new DataView(bytes.buffer);
    if (wide) view.setUint32(offset, value, true); else view.setUint16(offset, value, true);
    return bytes;
  })];
}
