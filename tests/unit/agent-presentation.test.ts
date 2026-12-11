import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention, boundedText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { PendingInput } from '@ovh/core/contracts';
import { harness, clock } from './helpers';
import { timers } from './agent-helper';

test('spoken presentation is bounded with an exact remaining count while canonical request details stay complete', () => {
  const h = harness();
  const session = h.store.resume('/test');
  const options = { maxChars: 128, truncated: 'gekürzt, {remaining} weitere Zeichen' };
  const inputs = new PendingInputs({
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: timers().scheduler,
    attention: new StateAttention(() => ({ count: 0, summary: '' })),
    presentation: options,
  });
  const input: PendingInput = {
    requestId: parseId('req', h.ids.next('req')),
    source: 'worker',
    correlationId: 'original',
    kind: 'permission',
    question: 'What is the exact action? '.repeat(100),
    options: [{ id: 'unchanged-id', label: 'Genuine backend option', kind: 'allow_once' }],
    details: { command: 'original command '.repeat(1000) },
    expiresAt: '2026-12-10T12:05:00Z',
  };
  inputs.add(input, () => Promise.resolve());
  const presented = inputs.list()[0]!;
  expect(presented.presentation!.question.length).toBeLessThanOrEqual(128);
  expect(presented.presentation!.details.length).toBeLessThanOrEqual(128);
  expect(presented.presentation!.question).toContain(
    `gekürzt, ${presented.presentation!.questionRemaining} weitere`,
  );
  expect(presented.presentation!.details).toContain(
    `gekürzt, ${presented.presentation!.detailsRemaining} weitere`,
  );
  expect(presented.question).toBe(input.question);
  expect(presented.details).toEqual(input.details);
  expect(presented.options).toEqual(input.options);
  expect(h.store.record(input.requestId)?.data).toMatchObject({
    input: { question: input.question, details: input.details },
  });
  expect(boundedText('short', options)).toEqual({ text: 'short', remaining: 0 });
  expect(
    boundedText('x'.repeat(1000), {
      maxChars: 128,
      truncated: 'long marker '.repeat(100) + '{remaining}',
    }).text.length,
  ).toBe(128);
  inputs.close();
  h.store.close();
});
