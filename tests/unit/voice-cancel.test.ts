import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { requestCancellation } from '../../packages/core/src/agent-task/cancellation';
import { harness } from './helpers';
import { virtualTime } from './time';

function setup() {
  const time = virtualTime();
  const h = harness(undefined, time.clock);
  const sessionId = h.store.resume('/voice-cancel').id;
  const inputs = new PendingInputs({
    store: h.store,
    sessionId,
    clock: time.clock,
    scheduler: time.scheduler,
    attention: new StateAttention(() => ({ count: 0, summary: '' })),
  });
  let cancellations = 0;
  return {
    time,
    inputs,
    ports: {
      inputs,
      clock: time.clock,
      ids: h.ids,
      task: {
        taskId: parseId('task', h.ids.next('task')),
        state: 'running' as const,
        output: '',
        agent: 'worker',
        title: 'Check results',
      },
      presentation: {
        question: 'Cancel {title} on {agent}?',
        confirm: 'Cancel',
        decline: 'Continue',
      },
      cancel: () => {
        cancellations++;
        return Promise.resolve('requested' as const);
      },
    },
    cancellations: () => cancellations,
    close() {
      inputs.close();
      h.store.close();
    },
  };
}

test('missing or incomplete voice confirmation strings never authorize cancellation', () => {
  const s = setup();
  try {
    for (const presentation of [
      undefined,
      { ...s.ports.presentation, question: '' },
      { ...s.ports.presentation, confirm: '' },
      { ...s.ports.presentation, decline: '' },
    ]) {
      expect(() => requestCancellation({ ...s.ports, presentation })).toThrow(
        'not configured in profile strings',
      );
      expect(s.inputs.list()).toEqual([]);
    }
    expect(s.cancellations()).toBe(0);
  } finally {
    s.close();
  }
});

test('cancellation names the task and agent and stays open until answered', async () => {
  const s = setup();
  try {
    const result = requestCancellation(s.ports);
    expect(result).toMatchObject({ state: 'confirmation_required' });
    const input = s.inputs.list()[0]!;
    expect(input.question).toBe('Cancel Check results on worker?');
    expect(input.details).toMatchObject({ taskId: s.ports.task.taskId });
    expect(s.time.pending).toBe(0);
    s.time.advance(24 * 60 * 60 * 1000);
    expect(s.inputs.list()).toHaveLength(1);
    expect(s.cancellations()).toBe(0);
    await s.inputs.answer({ requestId: input.requestId, outcome: 'answered', optionId: 'cancel' });
    expect(s.cancellations()).toBe(1);
    expect(s.inputs.list()).toEqual([]);
  } finally {
    s.close();
  }
});
