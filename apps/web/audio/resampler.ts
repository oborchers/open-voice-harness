/** Streaming, band-limited polyphase conversion. Chunk boundaries do not reset phase. */
export class Resampler {
  private readonly radius = 24;
  private readonly phases = 512;
  private readonly kernels: Float32Array[];
  private data: number[] = [];
  private start = 0;
  private time = 0;
  private outputStart = 0;
  get sourceStart(): number {
    return this.outputStart;
  }
  constructor(
    private readonly from: number,
    private readonly to: number,
  ) {
    if (![from, to].every((rate) => Number.isFinite(rate) && rate >= 8000 && rate <= 192000))
      throw new Error('Unsupported sample rate');
    const cutoff = Math.min(1, to / from) * 0.94;
    this.kernels =
      from === to
        ? []
        : Array.from({ length: this.phases }, (_, phase) =>
            this.kernel(phase / this.phases, cutoff),
          );
  }
  reset(): void {
    this.data = [];
    this.start = 0;
    this.time = 0;
    this.outputStart = 0;
  }
  private kernel(fraction: number, cutoff: number): Float32Array {
    const weights = Float32Array.from({ length: this.radius * 2 }, (_, index) => {
      const x = index - this.radius + 1 - fraction;
      const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
      const window =
        0.42 +
        0.5 * Math.cos((Math.PI * x) / this.radius) +
        0.08 * Math.cos((2 * Math.PI * x) / this.radius);
      return sinc * window;
    });
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return weights.map((weight) => weight / total);
  }
  convert(input: Float32Array): Float32Array {
    this.outputStart = this.time;
    if (this.from === this.to) {
      this.time += input.length;
      return input.slice();
    }
    for (const sample of input) this.data.push(sample);
    return this.produce(this.start + this.data.length - this.radius);
  }
  /** Finish the buffered source when playback would otherwise underrun. */
  drain(): Float32Array {
    this.outputStart = this.time;
    return this.produce(this.start + this.data.length);
  }
  private produce(end: number): Float32Array {
    const output: number[] = [];
    while (this.time < end) {
      const center = Math.floor(this.time);
      const fraction = Math.min(this.phases - 1, Math.floor((this.time - center) * this.phases));
      const weights = this.kernels[fraction]!;
      let value = 0;
      for (let i = 0; i < weights.length; i++)
        value += (this.data[center - this.radius + 1 + i - this.start] ?? 0) * weights[i]!;
      output.push(value);
      this.time += this.from / this.to;
    }
    const discard = Math.max(0, Math.floor(this.time) - this.radius - this.start);
    this.data = this.data.slice(discard);
    this.start += discard;
    return Float32Array.from(output);
  }
}

/** Local wake prefix. It remains available when the provider is closed in a later policy. */
export class CapturePrefix {
  private readonly samples: Float32Array;
  private position = 0;
  private count = 0;
  constructor(capacity = 18000) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error('Invalid capture capacity');
    this.samples = new Float32Array(capacity);
  }
  append(input: Float32Array): void {
    for (const sample of input) {
      this.samples[this.position] = sample;
      this.position = (this.position + 1) % this.samples.length;
      this.count = Math.min(this.count + 1, this.samples.length);
    }
  }
  snapshot(): Float32Array {
    return Float32Array.from(
      { length: this.count },
      (_, i) =>
        this.samples[(this.position - this.count + i + this.samples.length) % this.samples.length]!,
    );
  }
}
