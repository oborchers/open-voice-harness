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
  /** Remove whole quiet blocks, stopping before the first block above the RMS floor. */
  trimQuiet(limit: number, threshold: number, blockSize: number): number {
    let count = 0;
    while (count + blockSize <= limit && this.size >= blockSize) {
      let energy = 0;
      for (let i = 0; i < blockSize; i++) {
        const sample = this.samples[(this.read + i) % this.samples.length]!;
        energy += sample * sample;
      }
      if (Math.sqrt(energy / blockSize) > threshold) break;
      this.read = (this.read + blockSize) % this.samples.length;
      this.size -= blockSize;
      count += blockSize;
    }
    return count;
  }
  clear(): void {
    this.read = 0;
    this.size = 0;
  }
}
