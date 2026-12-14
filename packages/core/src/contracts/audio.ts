import type { AudioHeader } from './generated';
import type { AudioPacket } from './ports';
import { audioSpec } from './audio-spec';
import { InputError } from './input-error';

/** ovh.audio.v1: uint32le JSON length, UTF-8 header, PCM16LE body. */
function header(value: unknown): AudioHeader {
  if (!value || typeof value !== 'object') throw new InputError('Invalid audio header');
  const record = value as { [key: string]: unknown };
  const properties = audioSpec.header.properties;
  const required: readonly string[] = audioSpec.header.required;
  if (Object.keys(record).some((key) => !Object.hasOwn(properties, key)))
    throw new InputError('Invalid audio header fields');
  for (const [key, rule] of Object.entries(properties)) {
    if (!Object.hasOwn(record, key) && !required.includes(key)) continue;
    const n = record[key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n))
      throw new InputError('Invalid audio number');
    if ('const' in rule && n !== rule.const) throw new InputError('Invalid audio constant');
    if (('minimum' in rule && n < rule.minimum) || ('maximum' in rule && n > rule.maximum))
      throw new InputError('Invalid audio range');
  }
  return value as AudioHeader;
}
export function encodeAudio(packet: AudioPacket): Uint8Array<ArrayBuffer> {
  const parsed = header(packet.header);
  if (parsed.samples !== packet.samples.length) throw new Error('Audio sample count mismatch');
  const json = new TextEncoder().encode(JSON.stringify(parsed));
  const bytes = new Uint8Array(4 + json.length + packet.samples.length * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, json.length, true);
  bytes.set(json, 4);
  packet.samples.forEach((value, i) => view.setInt16(4 + json.length + i * 2, value, true));
  return bytes;
}
export function decodeAudio(bytes: Uint8Array): AudioPacket {
  if (bytes.length < 4) throw new InputError('Truncated audio frame');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(0, true);
  if (size > audioSpec.framing.maxHeaderBytes || size + 4 > bytes.length)
    throw new InputError('Invalid audio header length');
  const parsed = header(JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size))));
  if (bytes.length !== size + 4 + parsed.samples * 2)
    throw new InputError('Truncated audio samples');
  const samples = Int16Array.from({ length: parsed.samples }, (_, i) =>
    view.getInt16(4 + size + i * 2, true),
  );
  return { header: parsed, samples };
}
