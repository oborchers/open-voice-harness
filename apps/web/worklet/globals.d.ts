export {};
declare global {
  const sampleRate: number;
  const currentFrame: number;
  class AudioWorkletProcessor {
    readonly port: MessagePort;
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  }
  function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;
}
