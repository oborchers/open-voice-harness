import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import { parseId, type PendingInput } from '@ovh/core/contracts';
import { harness, clock } from './helpers';
import { timers } from './agent-helper';

test('reconstruction expires abandoned built-in permissions while preserving restorable backend requests', async () => {
  const h = harness();
  const sessionId = h.store.resume('/test').id;
  const timer = timers();
  const ports = {
    store: h.store,
    sessionId,
    clock,
    scheduler: timer.scheduler,
    attention: new StateAttention(() => ({ count: 0, summary: '' })),
  };
  const builtin: PendingInput = {
    requestId: parseId('req', h.ids.next('req')),
    source: 'builtin',
    correlationId: 'builtin-tool:write',
    kind: 'permission',
    question: 'Write the file?',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
    details: {},
  };
  const backend = {
    ...builtin,
    requestId: parseId('req', h.ids.next('req')),
    source: 'backend',
    correlationId: 'backend-permission',
  };
  let forwarded = 0;
  const callback = () => {
    forwarded++;
    return Promise.resolve();
  };
  const original = new PendingInputs(ports);
  original.add(builtin, callback);
  original.add(backend, callback);
  original.close();
  const resumed = new PendingInputs(ports);
  try {
    expect(h.store.record(builtin.requestId)).toMatchObject({
      state: 'expired',
      data: { answer: { requestId: builtin.requestId, outcome: 'timeout' } },
    });
    expect(h.store.openRequests(sessionId).map(({ id }) => id)).toEqual([backend.requestId]);
    await expect(
      resumed.answer({ requestId: builtin.requestId, outcome: 'answered', optionId: 'allow' }),
    ).rejects.toThrow('Request is not open');
    resumed.restore(backend, callback);
    resumed.restore(backend, callback);
    expect(resumed.list()).toEqual([backend]);
    await resumed.answer({ requestId: backend.requestId, outcome: 'answered', optionId: 'allow' });
    expect(forwarded).toBe(1);
    expect(h.store.openRequests(sessionId)).toEqual([]);
  } finally {
    resumed.close();
    h.store.close();
  }
});
