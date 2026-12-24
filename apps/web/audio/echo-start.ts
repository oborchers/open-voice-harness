/** How much of the voice an iPhone needs to hear before it removes it from the microphone. */
const learningSeconds = 6;
/** The echo reaches the microphone a little later than the device plays the voice. */
const tailSeconds = 0.3;

/**
 * Hides the microphone while the first seconds of the voice are audible. Until the phone has
 * learned the echo, the model would hear itself, duck and interrupt itself. The microphone is
 * open whenever the device is silent, also with the sound off.
 */
export class EchoStart {
  private learning = 0;
  private tail = 0;
  constructor(private readonly rate: number) {}
  start(): void {
    this.learning = learningSeconds * this.rate;
  }
  /** What the device plays in this block. */
  played(output: Float32Array | undefined): void {
    if (this.learning <= 0 || !output?.some((sample) => Math.abs(sample) > 0.001)) return;
    this.learning -= output.length;
    this.tail = tailSeconds * this.rate;
  }
  microphone(input: Float32Array): Float32Array {
    if (this.tail <= 0) return input;
    this.tail -= input.length;
    return new Float32Array(input.length);
  }
}
