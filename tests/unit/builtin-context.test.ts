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

for (const window of [1000, 1000000]) {
  test(`context pressure follows model window ${window}, independent of characters`, async () => {
    const seen: ModelTurn[] = [];
    const h = builtinHarness({
      effect: () => Promise.resolve('x'.repeat(70000)),
      model: {
        capabilities: () =>
          Promise.resolve({ contextWindowTokens: window, maxOutputTokens: 50000 }),
        turn: (turn) => {
          seen.push(structuredClone(turn));
          return Promise.resolve(step(seen.length === 3 ? 900 : 100, seen.length === 4));
        },
      },
    });
    try {
      h.backend.submit(h.submission);
      await turns(300);
      expect(h.backend.status(h.submission.taskId)).toBe('completed');
      expect(seen).toHaveLength(4);
      expect(seen[3]!.maxOutputTokens).toBe(50000);
      expect(seen[3]!.exchanges[0]!.results[0]!.text.includes('removed to free')).toBe(
        window === 1000,
      );
      expect(h.backend.result(h.submission.taskId).usage).toMatchObject({
        prunedOutputs: window === 1000 ? 1 : 0,
        compactions: 0,
      });
      expect(seen.every((turn) => !turn.compact)).toBe(true);
    } finally {
      h.close();
    }
  });
}

for (const failure of [false, true]) {
  test(`pruning precedes compaction; context failure after recovery is ${failure}`, async () => {
    const seen: ModelTurn[] = [];
    const h = builtinHarness({
      effect: () => Promise.resolve('effect-result'.repeat(100)),
      model: {
        capabilities: () => Promise.resolve({ contextWindowTokens: 1000 }),
        turn: (turn) => {
          seen.push(structuredClone(turn));
          if (turn.compact) return Promise.resolve(step(100, true));
          return Promise.resolve(step(seen.length >= 3 ? 900 : 100, seen.length === 6 && !failure));
        },
      },
    });
    try {
      h.backend.submit(h.submission);
      await turns(400);
      const summary = seen.find((turn) => turn.compact)!;
      expect(summary.tools).toEqual([]);
      expect(summary.exchanges).toEqual([]);
      const quoted = JSON.parse(summary.summary!.text) as { exchanges: ModelExchange[] };
      expect(quoted.exchanges).toHaveLength(2);
      expect(quoted.exchanges[0]!.results[0]!.text).toContain('removed to free');
      const resumed = seen[5]!;
      expect(resumed.exchanges).toHaveLength(2);
      expect(resumed.exchanges[0]).toEqual(seen[3]!.exchanges.at(-1));
      expect(resumed.exchanges[1]!.response).toEqual(step(900));
      expect(resumed.exchanges[1]!.results[0]!.text).toContain('effect-result');
      expect(resumed.summary?.text).toContain('External summary');
      expect(String(resumed.instructions)).toBe('Trusted profile');
      expect(String(resumed.task)).toBe('Perform work');
      const result = h.backend.result(h.submission.taskId);
      expect(result.state).toBe(failure ? 'failed' : 'completed');
      if (failure) expect(result.output).toContain('context_limit');
      expect(result.usage?.compactions).toBe(1);
      expect(
        h.store
          .calls(h.sessionId)
          .every((call) => JSON.stringify(call.data).includes('effect-result')),
      ).toBe(true);
    } finally {
      h.close();
    }
  });
}

test('unknown window continues with warning and recovers provider overflow without replaying effects', async () => {
  let calls = 0;
  const h = builtinHarness({
    effect: () => Promise.resolve('effect-result'.repeat(100)),
    model: {
      turn: (turn) => {
        calls++;
        if (turn.compact) return Promise.resolve(step(10, true));
        if (calls === 4 || calls === 5)
          return Promise.reject(new Error('maximum context length exceeded'));
        return Promise.resolve(step(100, calls === 7));
      },
    },
  });
  try {
    h.backend.submit(h.submission);
    await turns(400);
    expect(h.backend.result(h.submission.taskId)).toMatchObject({
      state: 'completed',
      usage: { compactions: 1, prunedOutputs: 1 },
    });
    expect(h.backend.result(h.submission.taskId).usage?.warning).toContain('unknown');
    expect(h.proof.effects).toBe(3);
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
          if (!turn.compact) return Promise.resolve(step(calls === 3 ? 900 : 100));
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
      expect(calls).toBe(4);
    } finally {
      h.close();
    }
  });
}

for (const retry of [false, true]) {
  test(`97-percent pressure restores output after compaction usage ${retry ? 90 : 5} percent, retry ${retry}`, async () => {
    const compactLimits: (number | undefined)[] = [];
    const resumedLimits: (number | undefined)[] = [];
    let calls = 0;
    let compacted = false;
    const h = builtinHarness({
      effect: () => Promise.resolve('evidence'.repeat(1000)),
      model: {
        capabilities: () => Promise.resolve({ contextWindowTokens: 10000, maxOutputTokens: 4000 }),
        turn: (turn) => {
          calls++;
          if (turn.compact) {
            // Anthropic rejects tool_use/tool_result history without tool definitions.
            if (
              turn.tools.length === 0 &&
              turn.exchanges.some((exchange) => exchange.response.toolCalls.length)
            )
              return Promise.reject(new Error('400: tool_use blocks require tool definitions'));
            expect(turn.exchanges).toEqual([]);
            expect(turn.summary?.text).toContain('Quoted older task history');
            expect(turn.summary?.text).toContain('effect');
            compactLimits.push(turn.maxOutputTokens);
            compacted = true;
            return Promise.resolve(step(retry ? 9000 : 500, true));
          }
          if (compacted) {
            resumedLimits.push(turn.maxOutputTokens);
            return Promise.resolve({
              ...step(500, true),
              finish: (turn.maxOutputTokens ?? 0) < 4000 ? 'limit' : 'stop',
            });
          }
          if (retry && calls === 4) return Promise.reject(new Error('context_length_exceeded'));
          return Promise.resolve(step(calls >= 3 ? 9700 : 500));
        },
      },
    });
    try {
      h.backend.submit(h.submission);
      await turns(400);
      expect(h.backend.result(h.submission.taskId).state).toBe('completed');
      expect(compactLimits).toEqual([4000]);
      expect(resumedLimits).toEqual([4000]);
      expect(h.backend.result(h.submission.taskId).usage?.compactions).toBe(1);
    } finally {
      h.close();
    }
  });
}
