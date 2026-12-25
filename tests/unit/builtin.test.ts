import { expect, test } from 'bun:test';
import type { ModelTurn, ModelStep, ToolBoundary } from '@ovh/core/contracts';
import { taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { definition } from '@ovh/tools';
import { builtinHarness, completed, effectStep, turns } from '../builtin-helper';
import { rejects } from '../rejections';

const step = (): ModelStep => ({ ...effectStep, toolCalls: [...effectStep.toolCalls] });
const done = (): ModelStep => ({ ...completed, toolCalls: [] });

test('builtin journals parallel OVH call identities, envelopes and deduplicated acceptance', async () => {
  const history: ModelTurn[] = [];
  let count = 0;
  const h = builtinHarness({
    limits: { maxConcurrentTasks: 1 },
    model: {
      turn: (input) => {
        history.push(structuredClone(input));
        return Promise.resolve(
          ++count === 1
            ? { ...step(), toolCalls: [...step().toolCalls, ...step().toolCalls] }
            : done(),
        );
      },
    },
  });
  try {
    const accepted = h.backend.submit(h.submission);
    expect(h.backend.submit(h.submission)).toEqual(accepted);
    expect(() => h.backend.submit({ ...h.submission, prompt: taskText('Changed') })).toThrow(
      'conflict',
    );
    expect(() => h.backend.submit({ ...h.submission, idempotencyKey: 'parallel' })).toThrow(
      'concurrency',
    );
    await turns(40);
    expect(h.backend.result(h.submission.taskId)).toMatchObject({
      state: 'completed',
      output: 'Done',
    });
    expect(h.proof.effects).toBe(2);
    expect(h.proof.journaledBefore).toBe(2);
    const calls = h.store.calls(h.sessionId);
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => (call.data as { providerCallId: string }).providerCallId)).toEqual([
      `task:${h.submission.taskId}:0:0`,
      `task:${h.submission.taskId}:0:1`,
    ]);
    expect(history[1]!.exchanges[0]!.results[0]).toMatchObject({
      source: 'tool:effect',
      kind: 'tool_result',
    });
    expect(String(history[0]!.instructions)).toBe('Trusted profile');
    expect(String(history[0]!.task)).toBe('Perform work');
  } finally {
    h.close();
  }
});

test('denied effects are enveloped and a tool registered during a step is offered from the next one', async () => {
  const seen: ModelTurn[] = [];
  let calls = 0;
  const h = builtinHarness({
    before: () => Promise.resolve({ allowed: false, reason: 'Policy' }),
    model: {
      turn: (input) => {
        seen.push(structuredClone(input));
        calls++;
        if (calls === 1) {
          h.registry.register(definition('new_tool', 'Appeared after submit', {}), () =>
            Promise.resolve('never'),
          );
          return Promise.resolve(step());
        }
        if (calls === 2)
          return Promise.resolve({
            ...step(),
            toolCalls: [
              { name: 'new_tool', input: {} },
              { name: 'agent_submit', input: {} },
            ],
          });
        return Promise.resolve(done());
      },
    },
  });
  try {
    h.registry.register(definition('agent_submit', 'No recursive delegation', {}), () =>
      Promise.resolve('never'),
    );
    h.backend.submit(h.submission);
    await turns(70);
    expect(h.proof.effects).toBe(0);
    expect(h.proof.deniedAttempts).toBe(2);
    expect(seen[0]!.tools.map((tool) => tool.name)).not.toContain('new_tool');
    expect(seen[1]!.tools.map((tool) => tool.name)).toContain('new_tool');
    expect(seen.flatMap((turn) => turn.tools.map((tool) => tool.name))).not.toContain(
      'agent_submit',
    );
    expect(seen[1]!.exchanges[0]!.results[0]!.text).toContain('denied');
    expect(
      seen[2]!.exchanges[1]!.results.map((result) => JSON.parse(result.text) as { status: string }),
    ).toMatchObject([{ status: 'denied' }, { status: 'failed' }]);
  } finally {
    h.close();
  }
});

for (const [limits, expected] of [
  [{ maxSteps: 1 }, 'step_limit'],
  [{ maxCalls: 1 }, 'call_limit'],
  [{ maxTokens: 1 }, 'token_limit'],
  [{ maxContextChars: 100 }, 'context_limit'],
] as const) {
  test(`builtin enforces ${expected}`, async () => {
    const h = builtinHarness({
      limits,
      model: { turn: () => Promise.resolve({ ...step(), tokens: 2 }) },
    });
    try {
      h.backend.submit(h.submission);
      await turns(50);
      expect(h.backend.result(h.submission.taskId)).toMatchObject({ state: 'failed' });
      expect(h.backend.result(h.submission.taskId).output).toContain(expected);
    } finally {
      h.close();
    }
  });
}

test('builtin maps invalid model calls to a typed failure and output limits never dispatch effects', async () => {
  for (const [index, model] of [
    { turn: () => Promise.reject(new Error('Invalid model tool call: private provider detail')) },
    { turn: () => Promise.resolve({ ...step(), finish: 'limit' as const }) },
  ].entries()) {
    const h = builtinHarness({ model });
    try {
      h.backend.submit(h.submission);
      await turns();
      const result = h.backend.result(h.submission.taskId);
      expect(result.state).toBe('failed');
      expect(JSON.parse(result.output)).toMatchObject({
        kind: index === 0 ? 'model_error' : 'output_limit',
      });
      expect(h.proof.effects).toBe(0);
    } finally {
      h.close();
    }
  }
});

for (const phase of ['model', 'hook', 'effect'] as const) {
  test(`builtin cancellation during ${phase} stops later effects and preserves uncertainty`, async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before: ToolBoundary['before'] = async () => {
      if (phase === 'hook') await wait;
      return { allowed: true, reason: '' };
    };
    const h = builtinHarness({
      before,
      ...(phase === 'model'
        ? {
            model: {
              turn: async () => {
                await wait;
                return step();
              },
            },
          }
        : {}),
      ...(phase === 'effect'
        ? {
            effect: async () => {
              await wait;
              return 'late';
            },
          }
        : {}),
    });
    try {
      h.backend.submit(h.submission);
      await turns();
      expect(h.backend.cancel(h.submission.taskId)).toBe('requested');
      await turns();
      expect(h.backend.status(h.submission.taskId)).toBe(
        phase === 'model' ? 'cancelled' : 'unknown',
      );
      release();
      await turns(30);
      expect(h.proof.effects).toBe(phase === 'effect' ? 1 : 0);
      expect(h.timers.size).toBe(0);
      expect(h.backend.status(h.submission.taskId)).toBe(
        phase === 'model' ? 'cancelled' : 'unknown',
      );
    } finally {
      release();
      h.close();
    }
  });
}

for (const [ms, kind] of [
  [30000, 'step_timeout'],
  [120000, 'task_timeout'],
] as const) {
  test(`builtin ${kind} bounds a model that ignores its signal`, async () => {
    const h = builtinHarness({
      model: { turn: () => new Promise(() => {}) },
      limits: { stepTimeoutMs: ms === 120000 ? 200000 : 30000, taskTimeoutMs: 120000 },
    });
    try {
      h.backend.submit(h.submission);
      await turns();
      h.fire(ms);
      await turns();
      expect(h.backend.result(h.submission.taskId).output).toContain(kind);
      expect(h.proof.effects).toBe(0);
      expect(h.timers.size).toBe(0);
    } finally {
      h.close();
    }
  });
}

test('builtin shutdown and unsupported operations remain honest', async () => {
  const h = builtinHarness({ model: { turn: () => new Promise(() => {}) } });
  try {
    await rejects(h.backend.attach(h.submission.agentId, 'old'), 'reattach');
    await rejects(h.backend.steer(h.submission.taskId, taskText('Steer')), 'unavailable');
    await rejects(
      h.backend.answerRequest({
        requestId: 'req_00000000000000000000000000' as import('@ovh/core/contracts').RequestId,
        outcome: 'declined',
      }),
      'unavailable',
    );
    h.backend.submit(h.submission);
    await turns();
    h.backend.close();
    expect(h.backend.status(h.submission.taskId)).toBe('unknown');
    expect(h.backend.listAgents()).toEqual([]);
    expect(() => h.backend.submit(h.submission)).toThrow('Unknown');
  } finally {
    h.close();
  }
});

test('builtin lifecycle verifies its agent identity and terminal cancellation stays requested', async () => {
  const h = builtinHarness();
  const launch = {
    agentId: h.submission.agentId,
    cwd: '.',
    command: 'builtin',
    args: [],
    rules: [],
    skills: [],
    mcpServers: [],
    startTimeoutMs: 100,
    requestTimeoutMs: 100,
    operationTimeoutMs: 100,
  };
  try {
    expect(h.backend.listAgents()).toEqual([h.submission.agentId]);
    await h.backend.startAgent(launch);
    expect(h.backend.cancel(h.submission.taskId)).toBe('requested');
    h.backend.submit(h.submission);
    await turns(40);
    expect(h.backend.cancel(h.submission.taskId)).toBe('requested');
    h.backend.close();
    await rejects(h.backend.startAgent(launch), 'Unknown');
  } finally {
    h.close();
  }
});

test('a two-second model turn followed by a 29-second tool fits separate 30-second deadlines', async () => {
  let resolveModel!: (step: ModelStep) => void;
  let resolveTool!: (value: import('@ovh/core/contracts').JsonValue) => void;
  let calls = 0;
  const h = builtinHarness({
    limits: { stepTimeoutMs: 30000, taskTimeoutMs: 120000 },
    model: {
      turn: () =>
        ++calls === 1
          ? new Promise((resolve) => {
              resolveModel = resolve;
            })
          : Promise.resolve(done()),
    },
    effect: () =>
      new Promise((resolve) => {
        resolveTool = resolve;
      }),
  });
  try {
    h.backend.submit(h.submission);
    await turns();
    h.fire(2000);
    resolveModel(step());
    await turns();
    expect(h.proof.effects).toBe(1);
    h.fire(29000);
    resolveTool('Normal result within tool timeout');
    await turns(40);
    expect(h.backend.result(h.submission.taskId)).toMatchObject({
      state: 'completed',
      output: 'Done',
    });
    expect(h.store.calls(h.sessionId)[0]!.state).toBe('succeeded');
    expect(h.timers.size).toBe(0);
  } finally {
    h.close();
  }
});

test('builtin publishes text during inference and waits for the step before effects', async () => {
  const block = Promise.withResolvers<ModelStep>();
  const output: string[] = [];
  let count = 0;
  const h = builtinHarness({
    model: {
      turn(_input, _signal, onText) {
        if (++count !== 1) return Promise.resolve(done());
        onText?.('Working');
        onText?.(' on it');
        return block.promise;
      },
    },
  });
  const stop = h.backend.subscribe((event) => {
    if (event.type === 'progress' && event.output) output.push(event.output);
  });
  try {
    h.backend.submit(h.submission);
    await turns();
    expect(output).toEqual(['Working', 'Working on it']);
    expect(h.backend.result(h.submission.taskId)).toMatchObject({
      state: 'running',
      output: 'Working on it',
    });
    expect(h.proof.effects).toBe(0);
    block.resolve({ ...step(), text: 'Working on it' });
    await turns(40);
    expect(h.proof.effects).toBe(1);
    expect(h.backend.result(h.submission.taskId)).toMatchObject({
      state: 'completed',
      output: 'Done',
    });
  } finally {
    stop();
    h.close();
  }
});

test('a zero builtin task limit permits simultaneous work', async () => {
  const h = builtinHarness({
    limits: { maxConcurrentTasks: 0 },
    model: { turn: () => Promise.resolve(done()) },
  });
  try {
    const ids = Array.from({ length: 6 }, (_, index) =>
      parseId('task', 'task_' + String(index + 1).padStart(26, '0')),
    );
    for (const id of ids) {
      expect(h.backend.submit({ ...h.submission, taskId: id, idempotencyKey: id }).state).toBe(
        'accepted',
      );
    }
    await turns(40);
    expect(ids.every((id) => h.backend.status(id) === 'completed')).toBe(true);
  } finally {
    h.close();
  }
});
