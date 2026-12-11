/** Bounded ring of device-rate samples. No word repeats or silent middle drops. */
export class SampleRing {
  private readonly samples: Float32Array;
  private read = 0;
  size = 0;
  constructor(capacity: number) {
    this.samples = new Float32Array(capacity);
  }
  push(input: Float32Array): boolean {
    if (input.length > this.samples.length - this.size) return false;
    input.forEach((value, i) => {
      this.samples[(this.read + this.size + i) % this.samples.length] = value;
    });
    this.size += input.length;
    return true;
  }
  take(): number | undefined {
    if (!this.size) return undefined;
    const value = this.samples[this.read]!;
    this.read = (this.read + 1) % this.samples.length;
    this.size--;
    return value;
  }
  clear(): void {
    this.read = 0;
    this.size = 0;
  }
}
