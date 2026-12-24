/** How much of the voice an iPhone needs to hear before it removes it from the microphone. */
const learningSeconds = 6;

/**
 * Hides the microphone while the first seconds of the voice play. Until the phone has learned the
 * echo, the model would hear itself, duck and interrupt itself. The microphone is open in between.
 */
export class EchoStart {
  private frames = 0;
  constructor(private readonly rate: number) {}
  start(): void {
    this.frames = learningSeconds * this.rate;
  }
  microphone(input: Float32Array, playing: boolean): Float32Array {
    if (!playing || this.frames <= 0) return input;
    this.frames -= input.length;
    return new Float32Array(input.length);
  }
}
