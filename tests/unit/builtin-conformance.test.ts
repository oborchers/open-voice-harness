import { afterEach } from 'bun:test';
import { backendConformance } from '../conformance/backend';
import { builtinHarness, turns, effectStep } from '../builtin-helper';

const cleanups: (() => void)[] = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

backendConformance('builtin', () => {
  let allowed = true;
  let started = false;
  let effectObserved!: () => void;
  const effect = new Promise<void>((resolve) => {
    effectObserved = resolve;
  });
  const h = builtinHarness({
    model: {
      turn: () => {
        if (!started) {
          started = true;
          return Promise.resolve({ ...effectStep, toolCalls: [...effectStep.toolCalls] });
        }
        return new Promise(() => {});
      },
    },
    effect: () => {
      effectObserved();
      return Promise.resolve('observed');
    },
    before: () => Promise.resolve({ allowed, reason: allowed ? '' : 'Denied by policy' }),
  });
  cleanups.push(() => h.close());
  return {
    backend: h.backend,
    submission: h.submission,
    connect: () => Promise.resolve(),
    submissions: () => Number(started),
    loseAfterEffect: async () => {
      await effect;
      h.backend.close();
    },
    restore: () => {
      const restored = builtinHarness();
      cleanups.push(() => restored.close());
      return Promise.resolve(restored.backend);
    },
    effectProof: async () => {
      h.backend.submit(h.submission);
      await turns(40);
      allowed = false;
      await h.gate.run(
        {
          taskId: h.submission.taskId,
          step: 1,
          index: 0,
          scope: 'builtin',
          providerCallId: 'denied',
          providerGen: 0,
          name: 'effect',
          input: {},
        },
        () => true,
        { signal: new AbortController().signal, allowedTools: ['effect'] },
      );
      return h.proof;
    },
  };
});
