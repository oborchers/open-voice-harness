import type { ProbabilityModel } from '../audio/detector';
import type * as Ort from 'onnxruntime-web/wasm';
export type ModelRuntime = typeof Ort;

/** Silero v6.3 ABI: 512 samples at 16 kHz, 64 samples of context, recurrent [2,1,128] state. */
export async function sileroModel(
  bytes: ArrayBuffer,
  ort: ModelRuntime,
  wasmPaths = '/ort/',
): Promise<ProbabilityModel> {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = wasmPaths;
  ort.env.logLevel = 'error';
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  const rate = new ort.Tensor('int64', [16000n]);
  let state: Ort.Tensor = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
  let context = new Float32Array(64);
  return {
    async probability(frame) {
      const input = new Float32Array(576);
      input.set(context);
      input.set(frame, 64);
      const tensor = new ort.Tensor('float32', input, [1, 576]);
      try {
        const out = await session.run({ input: tensor, state, sr: rate });
        const value = out['output']?.data[0];
        const next = out['stateN'];
        if (typeof value !== 'number' || !Number.isFinite(value) || !next)
          throw new Error('Invalid Silero inference');
        context = frame.slice(-64);
        state.dispose();
        state = next;
        out['output']!.dispose();
        return value;
      } finally {
        tensor.dispose();
      }
    },
    reset() {
      context = new Float32Array(64);
      state.dispose();
      state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
    },
    async close() {
      await session.release();
      state.dispose();
      rate.dispose();
    },
  };
}
const fetchModel = () => fetch('/vad/silero_vad_v6.3.onnx');
export async function loadSilero(input?: {
  asset: () => Promise<Response>;
  runtime: ModelRuntime;
}): Promise<ProbabilityModel> {
  const response = await (input?.asset ?? fetchModel)();
  if (!response.ok) throw new Error('Silero model unavailable');
  return sileroModel(
    await response.arrayBuffer(),
    input?.runtime ?? (await import('onnxruntime-web/wasm')),
  );
}
