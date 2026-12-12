import { expect, test } from 'bun:test';
import type { JsonValue, ModelTurn } from '@ovh/core/contracts';
import { builtinHarness, completed, effectStep, turns } from '../builtin-helper';
import { rejects } from '../rejections';

const result = (envelope: { text: string } | undefined) =>
  JSON.parse(envelope!.text) as { status: string };

test('canonical-only task calls validate original arguments while Live and frozen-catalog lookups stay unavailable', async () => {
  const h = builtinHarness();
  let effects = 0;
  try {
    h.registry.register(
      {
        name: 'canonical',
        description: 'Optional constrained argument',
        parameters: { type: 'object', properties: { value: { type: 'string', pattern: '^ok$' } } },
      },
      () => {
        effects++;
        return Promise.resolve('ok');
      },
    );
    const request = {
      name: 'canonical',
      input: {} as JsonValue,
      providerGen: 0,
      scope: 'builtin',
      providerCallId: 'correlation',
    };
    expect(result(await h.gate.run(request)).status).toBe('unavailable');
    const task = { ...request, taskId: h.submission.taskId, step: 0, index: 0 };
    expect(
      result(
        await h.gate.run(task, () => true, {
          signal: new AbortController().signal,
          allowedTools: ['canonical'],
        }),
      ).status,
    ).toBe('succeeded');
    expect(effects).toBe(1);
    expect(
      result(
        await h.gate.run(
          { ...task, providerCallId: 'invalid', index: 1, input: { value: 'no' } },
          () => true,
          { allowedTools: ['canonical'] },
        ),
      ).status,
    ).toBe('failed');
    expect(
      result(
        await h.gate.run({ ...task, providerCallId: 'unselected', index: 2 }, () => true, {
          allowedTools: [],
        }),
      ).status,
    ).toBe('unavailable');
    expect(effects).toBe(1);
    h.gate.close();
    expect(await h.gate.run(task)).toBeUndefined();
  } finally {
    h.close();
  }
});

test('a pending task hook and journal survive voice cancellation and continue once', async () => {
  let allow!: (value: { allowed: boolean; reason: string }) => void;
  const h = builtinHarness({
    before: () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  });
  try {
    h.backend.submit(h.submission);
    await turns();
    h.gate.interrupt();
    h.gate.cancel();
    expect(h.store.calls(h.sessionId)[0]!.state).toBe('running');
    allow({ allowed: true, reason: '' });
    await turns(40);
    expect(h.backend.status(h.submission.taskId)).toBe('completed');
    expect(h.proof.effects).toBe(1);
  } finally {
    h.close();
  }
});

test('a replayed unknown task call reaches the model as an envelope and cannot become completed or repeat', async () => {
  let release!: (value: JsonValue) => void;
  const seen: ModelTurn[] = [];
  let calls = 0;
  const h = builtinHarness({
    effect: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    model: {
      turn: (input) => {
        seen.push(structuredClone(input));
        return Promise.resolve(
          ++calls === 1
            ? { ...effectStep, toolCalls: [...effectStep.toolCalls] }
            : { ...completed, toolCalls: [] },
        );
      },
    },
  });
  const controller = new AbortController();
  try {
    const pending = h.gate.run(
      {
        taskId: h.submission.taskId,
        step: 0,
        index: 0,
        scope: 'builtin',
        providerCallId: `task:${h.submission.taskId}:0:0`,
        providerGen: 0,
        name: 'effect',
        input: {},
      },
      () => !controller.signal.aborted,
      { signal: controller.signal, allowedTools: ['effect'] },
    );
    await turns();
    controller.abort();
    h.gate.cancel(h.submission.taskId);
    h.backend.submit(h.submission);
    await turns(40);
    expect(h.backend.status(h.submission.taskId)).toBe('unknown');
    expect(h.proof.effects).toBe(1);
    expect(result(seen[1]!.exchanges[0]!.results[0]).status).toBe('unknown');
    release('late');
    await rejects(pending, 'abort');
    expect(h.store.calls(h.sessionId)[0]!.state).toBe('unknown');
  } finally {
    h.close();
  }
});
