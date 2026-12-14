import { parseAudioControl } from '@ovh/core';
import { decodeAudio, InputError } from '@ovh/core/contracts';
import type { ClientLink } from '@ovh/core/contracts';

export class AudioFrameError extends Error {}

export function readAudioControl(data: string) {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    // JSON parser messages can quote the input.
    throw new AudioFrameError('Malformed control JSON');
  }
  try {
    return parseAudioControl(value);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    throw new AudioFrameError('Invalid audio control fields');
  }
}

export function readAudioPacket(data: Uint8Array) {
  try {
    return decodeAudio(data);
  } catch (error) {
    if (error instanceof SyntaxError) throw new AudioFrameError('Malformed PCM header JSON');
    if (!(error instanceof InputError)) throw error;
    throw new AudioFrameError(error.message);
  }
}

/** Reset after ten quiet seconds so occasional bad frames do not accumulate. */
export class AudioFrameErrors {
  private readonly counts = new WeakMap<ClientLink, { since: number; count: number }>();

  add(link: ClientLink, now: number): number {
    const previous = this.counts.get(link);
    if (previous && now - previous.since < 10_000) return ++previous.count;
    this.counts.set(link, { since: now, count: 1 });
    return 1;
  }
}
