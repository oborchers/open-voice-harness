import { expect, test } from 'bun:test';
import type { ModelCapabilities, ModelExchange, ModelStep, ModelTurn } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { builtinHarness, turns } from '../builtin-helper';

const step = (inputTokens = 100, stop = false): ModelStep => ({
  text: stop ? 'Done' : 'Working',
  finish: stop ? 'stop' : 'tools',
  toolCalls: stop ? [] : [{ name: 'effect', input: {} }],
  inputTokens,
  outputTokens: 10,
  tokens: inputTokens + 10,
});

test('high reported context use preserves full history and the explicit output limit', async () => {
  const seen: ModelTurn[] = [];
  const h = builtinHarness({
    effect: () => Promise.resolve('evidence'.repeat(1000)),
    model: {
      capabilities: () => Promise.resolve({ contextWindowTokens: 1000, maxOutputTokens: 50000 }),
      turn: (turn) => {
        seen.push(structuredClone(turn));
        return Promise.resolve(step(900, seen.length === 4));
      },
    },
  });
  try {
    h.backend.submit(h.submission);
    await turns(300);
    expect(h.backend.status(h.submission.taskId)).toBe('completed');
    expect(seen).toHaveLength(4);
    expect(seen.every((turn) => turn.maxOutputTokens === 50000 && !turn.compact)).toBe(true);
    expect(seen[3]!.exchanges[0]!.results[0]!.text).toContain('evidence'.repeat(1000));
    expect(h.backend.result(h.submission.taskId).usage).toMatchObject({
      prunedOutputs: 0,
      compactions: 0,
    });
  } finally {
    h.close();
  }
});

test('provider context errors compact history and keep tool results available without replay', async () => {
  let calls = 0;
  let originalId = '';
  const evidence = 'effect-result'.repeat(100);
  const h = builtinHarness({
    effect: () => Promise.resolve(evidence),
    model: {
      turn: (turn) => {
        calls++;
        if (calls === 4) {
          expect(turn.exchanges[0]!.results[0]!.text).toContain(evidence);
          originalId = turn.exchanges[0]!.results[0]!.id;
        }
        if ([4, 5, 6].includes(calls))
          return Promise.reject(new Error('maximum context length exceeded'));
        if (turn.compact) {
          expect(turn.tools).toEqual([]);
          const quoted = JSON.parse(turn.summary!.text) as { exchanges: ModelExchange[] };
          expect(quoted.exchanges[0]!.results[0]!.text).toContain(originalId);
          return Promise.resolve(step(100, true));
        }
        if (calls === 8)
          return Promise.resolve({
            ...step(),
            toolCalls: [
              { name: 'task_tool_result', input: { id: originalId, offset: 0, length: 2000 } },
            ],
          });
        if (calls === 9) expect(turn.exchanges.at(-1)!.results[0]!.text).toContain(evidence);
        return Promise.resolve(step(100, calls === 9));
      },
    },
  });
  try {
    h.backend.submit(h.submission);
    await turns(500);
    expect(h.backend.result(h.submission.taskId)).toMatchObject({
      state: 'completed',
      usage: { compactions: 1, prunedOutputs: 3 },
    });
    expect(h.proof.effects).toBe(3);
    expect(h.store.calls(h.sessionId).map((call) => call.state)).toEqual([
      'succeeded',
      'succeeded',
      'succeeded',
      'succeeded',
    ]);
  } finally {
    h.close();
  }
});

test('task result paging exposes only completed results from the originating task', async () => {
  const h = builtinHarness();
  const taskId = h.submission.taskId;
  const other = parseId('task', `task_${'1'.repeat(26)}`);
  let sequence = 0;
  const run = (
    owner: typeof taskId,
    name: string,
    input: import('@ovh/core/contracts').JsonValue,
  ) =>
    h.gate.run(
      {
        taskId: owner,
        scope: 'builtin',
        providerCallId: `test:${++sequence}`,
        providerGen: 0,
        name,
        input,
      },
      () => true,
      { allowedTools: ['effect', 'task_tool_result'] },
    );
  try {
    await run(other, 'effect', {});
    const original = (await run(taskId, 'effect', {}))!;
    const first = (await run(taskId, 'task_tool_result', {
      id: original.id,
      offset: 0,
      length: 5,
    }))!;
    const second = (await run(taskId, 'task_tool_result', {
      id: original.id,
      offset: 5,
      length: 1000,
    }))!;
    const list = (await run(taskId, 'task_tool_result', { id: null, offset: 0, length: 1 }))!;
    const foreign = (await run(other, 'task_tool_result', {
      id: original.id,
      offset: 0,
      length: 10,
    }))!;
    const previousPage = (await run(taskId, 'task_tool_result', {
      id: first.id,
      offset: 0,
      length: 2000,
    }))!;
    type Page = { result: { content: unknown; nextOffset: number | null } };
    expect((JSON.parse(first.text) as Page).result).toEqual({
      content: original.text.slice(0, 5),
      nextOffset: 5,
    });
    expect((JSON.parse(second.text) as Page).result).toEqual({
      content: original.text.slice(5),
      nextOffset: null,
    });
    expect((JSON.parse(list.text) as Page).result).toEqual({
      content: [{ name: 'effect', id: original.id, length: original.text.length }],
      nextOffset: null,
    });
    expect((JSON.parse(previousPage.text) as Page).result.content).toBe(first.text);
    expect(foreign.text).toContain('Unknown result reference');
    expect(h.proof.effects).toBe(2);
  } finally {
    h.close();
  }
});

test('no default task, token, call or step cap; model output maximum is preserved', async () => {
  let calls = 0;
  const seen: ModelTurn[] = [];
  const h = builtinHarness({
    model: {
      capabilities: () => Promise.resolve({ maxOutputTokens: 64000 }),
      turn: (turn) => {
        seen.push(turn);
        return Promise.resolve({
          ...step(2000, ++calls > 12),
          toolCalls:
            calls > 12 ? [] : Array.from({ length: 3 }, () => ({ name: 'effect', input: {} })),
        });
      },
    },
  });
  try {
    h.backend.submit(h.submission);
    await turns(1200);
    expect(h.backend.status(h.submission.taskId)).toBe('completed');
    expect(h.proof.effects).toBe(36);
    expect(h.backend.result(h.submission.taskId).usage?.totalTokens).toBeGreaterThan(16000);
    expect(seen.every((turn) => turn.maxOutputTokens === 64000)).toBe(true);
    expect(h.timers.size).toBe(0);
  } finally {
    h.close();
  }
});

test('parallel tool calls start through the gate before either completes', async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const h = builtinHarness({
    effectClass: 'read',
    effect: async () => {
      await wait;
      return 'ok';
    },
    model: {
      turn: () =>
        Promise.resolve(
          ++calls === 1
            ? {
                ...step(),
                toolCalls: [
                  { name: 'effect', input: {} },
                  { name: 'effect', input: {} },
                ],
              }
            : step(100, true),
        ),
    },
  });
  try {
    h.backend.submit(h.submission);
    await turns(60);
    expect(h.proof.effects).toBe(2);
    expect(h.store.calls(h.sessionId).map((call) => call.state)).toEqual(['running', 'running']);
    release();
    await turns(120);
    expect(h.backend.status(h.submission.taskId)).toBe('completed');
  } finally {
    release();
    h.close();
  }
});

test('writing is an ordering barrier and denial does not stop another read', async () => {
  const order: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = { name: 'effect', input: {} };
  const write = { name: 'write', input: {} };
  const denied = { name: 'blocked_read', input: {} };
  const h = builtinHarness({
    before: (_id, name) => Promise.resolve({ allowed: name !== denied.name, reason: 'denied' }),
    effectClass: 'read',
    effect: async () => {
      order.push('read');
      await wait;
      return 'read';
    },
    model: {
      turn: (turn) => {
        if (!turn.exchanges.length)
          return Promise.resolve({ ...step(), toolCalls: [read, denied, write, read] });
        expect(
          turn.exchanges[0]!.results.map(
            (result) => (JSON.parse(result.text) as { status: string }).status,
          ),
        ).toEqual(['succeeded', 'denied', 'succeeded', 'succeeded']);
        return Promise.resolve(step(100, true));
      },
    },
  });
  h.registry.register(
    { name: write.name, effect: 'write', description: 'write', parameters: { type: 'object' } },
    () => {
      order.push('write');
      return Promise.resolve('write');
    },
  );
  h.registry.register(
    { name: denied.name, effect: 'read', description: 'denied', parameters: { type: 'object' } },
    () => {
      throw new Error('Denied read must not run');
    },
  );
  try {
    h.backend.submit(h.submission);
    await turns(60);
    expect(order).toEqual(['read']);
    expect(h.proof.deniedAttempts).toBe(1);
    release();
    await turns(120);
    expect(order).toEqual(['read', 'write', 'read']);
    expect(h.backend.status(h.submission.taskId)).toBe('completed');
  } finally {
    release();
    h.close();
  }
});

test('default concurrency four and configured concurrency preserve isolated cancellation', async () => {
  const h = builtinHarness({
    model: {
      turn: (_turn, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
        ),
    },
  });
  try {
    const submissions = Array.from({ length: 5 }, (_, i) => ({
      ...h.submission,
      taskId: parseId('task', `task_${String(i).padStart(26, '0')}`),
      idempotencyKey: `task-${i}`,
    }));
    for (const submission of submissions.slice(0, 4)) h.backend.submit(submission);
    expect(h.backend.capabilities.maxConcurrentTasks).toBe(4);
    expect(() => h.backend.submit(submissions[4]!)).toThrow('concurrency');
    await turns(40);
    h.fire(120000);
    await turns();
    expect(submissions.slice(0, 4).map((s) => h.backend.status(s.taskId))).toEqual([
      'running',
      'running',
      'running',
      'running',
    ]);
    h.backend.cancel(submissions[0]!.taskId);
    await turns(30);
    expect(h.backend.status(submissions[0]!.taskId)).toBe('cancelled');
    expect(h.backend.status(submissions[1]!.taskId)).toBe('running');
    h.backend.submit(submissions[4]!);
  } finally {
    h.close();
  }
});

for (const [capabilities, result, limits, kind] of [
  [{}, step(), { maxCostUsd: 1 }, 'cost_metadata_unavailable'],
  [{ inputCostPerToken: 0.01, outputCostPerToken: 0.01 }, step(), { maxCostUsd: 1 }, 'cost_limit'],
  [
    { inputCostPerToken: 0.01, outputCostPerToken: 0.01 },
    { text: '', toolCalls: [], finish: 'stop' },
    { maxCostUsd: 1 },
    'cost_usage_unavailable',
  ],
] as const) {
  test(`explicit budget reports ${kind}`, async () => {
    const h = builtinHarness({
      limits,
      model: {
        capabilities: () => Promise.resolve(capabilities as ModelCapabilities),
        turn: () => Promise.resolve(result as ModelStep),
      },
    });
    try {
      h.backend.submit(h.submission);
      await turns(60);
      expect(h.backend.result(h.submission.taskId).output).toContain(kind);
      expect(h.proof.effects).toBe(0);
    } finally {
      h.close();
    }
  });
}

for (const mode of ['limit', 'tools', 'empty', 'context', 'error'] as const) {
  test(`failed compaction ${mode} stops honestly without executing summary calls`, async () => {
    let calls = 0;
    const h = builtinHarness({
      model: {
        capabilities: () => Promise.resolve({ contextWindowTokens: 1000 }),
        turn: (turn) => {
          calls++;
          if (!turn.compact) {
            if (calls > 3) return Promise.reject(new Error('prompt is too long'));
            return Promise.resolve(step(900));
          }
          if (mode === 'context' || mode === 'error')
            return Promise.reject(
              new Error(mode === 'context' ? 'prompt is too long' : 'provider offline'),
            );
          return Promise.resolve({
            text: mode === 'empty' ? '' : 'summary',
            finish: mode === 'limit' ? 'limit' : mode === 'tools' ? 'tools' : 'stop',
            toolCalls: mode === 'tools' ? [{ name: 'effect', input: {} }] : [],
          });
        },
      },
    });
    try {
      h.backend.submit(h.submission);
      await turns(300);
      expect(h.backend.result(h.submission.taskId).output).toContain(
        mode === 'error' ? 'model_error' : 'context_limit',
      );
      expect(h.proof.effects).toBe(3);
      expect(calls).toBe(5);
    } finally {
      h.close();
    }
  });
}
