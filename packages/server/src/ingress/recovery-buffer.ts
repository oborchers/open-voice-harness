import type { AudioPacket } from '@ovh/core/contracts';

/** Retain source PCM until the browser has played it or an explicit limit evicts it. */
export class RecoveryBuffer {
  private frames: AudioPacket[] = [];
  private samples = 0;
  private lostThrough: number | undefined;
  private readonly capacity: number;
  constructor(seconds?: number) {
    // Up to 32 MiB of 16-bit mono PCM per call.
    this.capacity = Math.min(16 * 1024 * 1024, Math.ceil((seconds ?? Infinity) * 24000));
  }
  get overflow(): boolean {
    return this.lostThrough !== undefined;
  }
  append(frame: AudioPacket): void {
    this.frames.push(frame);
    this.samples += frame.samples.length;
    let excess = this.samples - this.capacity;
    while (excess > 0) {
      const first = this.frames[0]!;
      const removed = Math.min(excess, first.samples.length);
      this.lostThrough = first.header.position + removed;
      this.samples -= removed;
      excess -= removed;
      if (removed === first.samples.length) this.frames.shift();
      else this.frames[0] = suffix(first, removed);
    }
  }
  acknowledge(position: number): void {
    let count = 0;
    for (const { header, samples } of this.frames) {
      if (header.position + samples.length > position) break;
      this.samples -= samples.length;
      count++;
    }
    if (count) this.frames.splice(0, count);
  }
  covers(cursor?: { segment: number; samplePosition: number }): boolean {
    return (
      this.lostThrough === undefined ||
      (cursor !== undefined && cursor.samplePosition >= this.lostThrough)
    );
  }
  replay(cursor?: { segment: number; samplePosition: number }): AudioPacket[] {
    return this.frames.flatMap((frame) => {
      const skip = cursor ? Math.max(0, cursor.samplePosition - frame.header.position) : 0;
      return skip >= frame.samples.length ? [] : [suffix(frame, skip)];
    });
  }
  clear(): void {
    this.frames = [];
    this.samples = 0;
    this.lostThrough = undefined;
  }
}

function suffix(frame: AudioPacket, skip: number): AudioPacket {
  const samples = frame.samples.subarray(skip);
  return {
    samples,
    header: { ...frame.header, position: frame.header.position + skip, samples: samples.length },
  };
}
