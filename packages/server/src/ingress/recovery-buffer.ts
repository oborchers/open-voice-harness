import type { AudioPacket } from '@ovh/core/contracts';

/** Five seconds of source PCM, also retaining recent unacknowledged output. */
export class RecoveryBuffer {
  private frames: AudioPacket[] = [];
  private samples = 0;
  overflow = false;
  constructor(private readonly capacity = 120000) {}
  append(frame: AudioPacket): void {
    this.frames.push(frame);
    this.samples += frame.samples.length;
    while (this.samples > this.capacity) {
      this.samples -= this.frames.shift()!.samples.length;
      this.overflow = true;
    }
  }
  covers(cursor?: { segment: number; samplePosition: number }): boolean {
    const first = this.frames[0];
    if (!first || !this.overflow) return true;
    return cursor !== undefined && cursor.samplePosition >= first.header.position;
  }
  replay(cursor?: { segment: number; samplePosition: number }): AudioPacket[] {
    return this.frames.flatMap((frame) => {
      const skip = cursor ? Math.max(0, cursor.samplePosition - frame.header.position) : 0;
      if (skip >= frame.samples.length) return [];
      const samples = frame.samples.slice(skip);
      return [
        {
          samples,
          header: {
            ...frame.header,
            position: frame.header.position + skip,
            samples: samples.length,
          },
        },
      ];
    });
  }
  clear(): void {
    this.frames = [];
    this.samples = 0;
    this.overflow = false;
  }
}
