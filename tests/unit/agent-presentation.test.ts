import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { PendingInput } from '@ovh/core/contracts';
import { harness, clock } from './helpers';
import { timers } from './agent-helper';

test('pending requests preserve full questions, details and exact options', () => {
  const h = harness();
  const session = h.store.resume('/test');
  const inputs = new PendingInputs({
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: timers().scheduler,
    attention: new StateAttention(() => ({ count: 0, summary: '' })),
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
  expect(presented.question).toBe(input.question);
  expect(presented.details).toEqual(input.details);
  expect(presented.options).toEqual(input.options);
  expect(h.store.record(input.requestId)?.data).toMatchObject({
    input: { question: input.question, details: input.details },
  });
  inputs.close();
  h.store.close();
});
