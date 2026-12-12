/** Device-rate samples in playback order. Capture rings keep a fixed capacity. */
export class SampleRing {
  private samples: Float32Array;
  private read = 0;
  size = 0;
  constructor(
    capacity: number,
    private readonly grow = false,
  ) {
    this.samples = new Float32Array(capacity);
  }
  push(input: Float32Array): boolean {
    if (input.length > this.samples.length - this.size) {
      if (!this.grow) return false;
      this.expand(this.size + input.length);
    }
    input.forEach((value, i) => {
      this.samples[(this.read + this.size + i) % this.samples.length] = value;
    });
    this.size += input.length;
    return true;
  }
  private expand(required: number): void {
    const samples = new Float32Array(Math.max(required, this.samples.length * 2));
    const first = Math.min(this.size, this.samples.length - this.read);
    samples.set(this.samples.subarray(this.read, this.read + first));
    samples.set(this.samples.subarray(0, this.size - first), first);
    this.samples = samples;
    this.read = 0;
  }
  take(): number | undefined {
    if (!this.size) return undefined;
    const value = this.samples[this.read]!;
    this.read = (this.read + 1) % this.samples.length;
    this.size--;
    return value;
  }
  /** Remove whole silent blocks, stopping at the first nonzero sample. */
  trimSilence(limit: number, blockSize: number): number {
    let count = 0;
    while (count + blockSize <= limit && this.size >= blockSize) {
      for (let i = 0; i < blockSize; i++) {
        if (this.samples[(this.read + i) % this.samples.length] !== 0) return count;
      }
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
