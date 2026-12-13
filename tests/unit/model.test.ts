import { expect, test } from 'bun:test';
import type { ModelRuntime } from '../../apps/web/platform/model';
import { sileroModel, loadSilero, warmSilero } from '../../apps/web/platform/model';

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => '',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

function runtime() {
  const inputs: { input: Tensor; state: Tensor; sr: Tensor }[] = [];
  let valid = true;
  let released = 0;
  class Tensor {
    disposed = false;
    constructor(
      readonly type: string,
      readonly data: Float32Array | bigint[],
      readonly dims: readonly number[] = [],
    ) {}
    dispose() {
      this.disposed = true;
    }
  }
  const session = {
    run(value: { input: Tensor; state: Tensor; sr: Tensor }) {
      inputs.push(value);
      return Promise.resolve(
        valid
          ? {
              output: new Tensor('float32', new Float32Array([0.75])),
              stateN: new Tensor('float32', new Float32Array(256), [2, 1, 128]),
            }
          : { output: new Tensor('float32', new Float32Array([NaN])) },
      );
    },
    release() {
      released++;
      return Promise.resolve();
    },
  };
  const ort = {
    env: { wasm: { numThreads: 4, wasmPaths: '' }, logLevel: '' },
    Tensor,
    InferenceSession: {
      create() {
        return Promise.resolve(session);
      },
    },
  } as unknown as ModelRuntime;
  return {
    ort,
    inputs,
    invalid() {
      valid = false;
    },
    get released() {
      return released;
    },
  };
}
test('Silero v6.3 runner preserves recurrent state and onset context at the pinned 16 kHz ABI', async () => {
  const r = runtime();
  const model = await sileroModel(new ArrayBuffer(1), r.ort);
  expect(r.ort.env.wasm.numThreads).toBe(1);
  expect(r.ort.env.wasm.wasmPaths).toBe('/ort/');
  expect(await model.probability(new Float32Array(512).fill(0.5))).toBe(0.75);
  expect(await model.probability(new Float32Array(512).fill(0.25))).toBe(0.75);
  expect(r.inputs[0]!.input.dims).toEqual([1, 576]);
  expect(r.inputs[0]!.sr.data).toEqual([16000n]);
  expect([...r.inputs[1]!.input.data.slice(0, 64)]).toEqual(Array.from({ length: 64 }, () => 0.5));
  expect(r.inputs[0]!.state.disposed).toBe(true);
  expect(r.inputs[0]!.input.disposed).toBe(true);
  model.reset();
  await model.probability(new Float32Array(512));
  expect([...r.inputs[2]!.input.data.slice(0, 64)]).toEqual(Array.from({ length: 64 }, () => 0));
  r.invalid();
  expect(await rejection(model.probability(new Float32Array(512)))).toContain('Invalid');
  expect(r.inputs.at(-1)!.input.disposed).toBe(true);
  await model.close();
  expect(r.released).toBe(1);
});
test('model fetch reports missing assets and supports an injected runtime without opening a network', async () => {
  const r = runtime();
  const model = await loadSilero({
    asset: () => Promise.resolve(new Response(new Uint8Array([0]))),
    runtime: r.ort,
  });
  await model.close();
  expect(
    await rejection(
      loadSilero({
        asset: () => Promise.resolve(new Response(null, { status: 404 })),
        runtime: r.ort,
      }),
    ),
  ).toContain('unavailable');
  warmSilero();
  expect(await rejection(loadSilero())).toContain('Network access is forbidden');
  expect(await rejection(loadSilero())).toContain('Network access is forbidden');
});
