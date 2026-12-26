import { expect, test } from 'bun:test';
import { builtinPorts } from '../../packages/server/src/bootstrap/builtin';
import { harness } from './helpers';

test('a built-in task that the store does not know still gets a model with usage tracking', () => {
  const { store } = harness();
  try {
    const sessionId = store.create('/test').id;
    const ports = builtinPorts(
      {
        tools: { modelDefinitions: () => [] },
        ruleState: { prompt: () => '', captureContext: () => (work) => work() },
        envelope: () => {
          throw new Error('unused');
        },
        usageStore: store,
      },
      {} as never,
      { home: '/test' },
    );
    const model = ports.modelForTask!(
      { adapter: 'openai-compatible', model: 'fixture', base_url: 'http://127.0.0.1:1' },
      {
        sessionId,
        taskId: 'task_00000000000000000000000000',
        workingFolder: '/test/work',
      } as never,
    );
    expect(model.turn).toBeInstanceOf(Function);
  } finally {
    store.close();
  }
});
