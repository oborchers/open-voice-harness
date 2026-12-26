/** In-process messages from the AudioWorklet to the browser. */
export type WorkletEvent =
  | { type: 'hearing-output'; pcm: Uint8Array; frame: number; rate: number }
  | { type: 'vad'; frame: Float32Array };
