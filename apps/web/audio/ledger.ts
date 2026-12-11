import type { AudioHeader } from '@ovh/core/contracts';

/** Relate actual device consumption to source-clock ranges, never to semantic messages. */
export class PlaybackLedger {
  private inputPosition = 0;
  private readonly sources: { start: number; header: AudioHeader }[] = [];
  private readonly output: { start: number; length: number; consumed: number; step: number }[] = [];
  played: { segment: number; samplePosition: number } | undefined;
  received(header: AudioHeader): void {
    this.sources.push({ start: this.inputPosition, header });
    this.inputPosition += header.samples;
  }
  queued(start: number, length: number, step: number): void {
    if (length) this.output.push({ start, length, consumed: 0, step });
  }
  consume(samples: number, rendered = true): void {
    while (samples > 0) {
      const block = this.output[0];
      if (!block) return;
      const count = Math.min(samples, block.length - block.consumed);
      block.consumed += count;
      samples -= count;
      const position = block.start + block.consumed * block.step;
      const lastSample = Math.max(0, Math.ceil(position) - 1);
      while (this.sources[1] && this.sources[1].start <= lastSample) this.sources.shift();
      const source = this.sources[0];
      if (source && rendered)
        this.played = {
          segment: source.header.segment,
          samplePosition:
            source.header.position +
            Math.min(source.header.samples, Math.max(0, Math.floor(position) - source.start)),
        };
      if (block.consumed === block.length) this.output.shift();
    }
  }
  clear(resetPlayed = false): void {
    this.inputPosition = 0;
    this.sources.length = 0;
    this.output.length = 0;
    if (resetPlayed) this.played = undefined;
  }
}
