import { expect, test } from 'bun:test';
import type { Task } from '@ovh/core/contracts';
import { taskBoard } from '../../apps/web/state/tasks';
import { taskStages } from '../../packages/server/src/ingress/trace-work';
import { Evidence } from '../../packages/server/src/ingress/trace-stage';

const created = '2026-12-27T20:10:00.000Z';

function task(state: Task['state'], data: Record<string, unknown> = {}) {
  return {
    id: 'task_00000000000000000000000001',
    state,
    data: {
      agent: 'desk',
      title: 'Check the build',
      createdAt: created,
      mailbox: { sender: 'desk' },
      ...data,
    },
  } as unknown as Task;
}
const view = (value: Task) => taskBoard({ [value.id]: value }, {}).tasks[0]!;
const taken = { backendSessionId: 'one' };

test('a task of a running session says that it waits, and since when', () => {
  expect(view(task('queued'))).toMatchObject({
    status: 'Waits for your session',
    waitingSince: created,
    tone: 'idle',
  });
  const other = view(task('queued', { mailbox: undefined }));
  expect(other.status).toBe('Queued');
  expect(other.waitingSince).toBeUndefined();
});

test('a task nobody took and a lost outcome are explained', () => {
  expect(view(task('failed', { startError: 'Nothing was started.' }))).toMatchObject({
    status: 'Not picked up',
    note: 'No session took it in time, so nothing was started.',
  });
  expect(view(task('failed', taken))).toMatchObject({ status: 'Failed' });
  expect(view(task('failed', taken)).note).toBeUndefined();
  expect(view(task('unknown', taken))).toMatchObject({ status: 'Outcome unknown' });
  expect(view(task('unknown', taken)).note).toContain('Check that session');
  expect(view(task('running', taken))).toMatchObject({ status: 'Running' });
});

test('the trace names the wait for a session instead of a missing step', () => {
  const started = (value: Task) =>
    taskStages(value, new Evidence([])).find(({ key }) => key === 'agentStarted');
  expect(started(task('queued'))).toMatchObject({
    status: 'open',
    detail: 'waits for a session',
    since: created,
  });
  expect(started(task('failed', { startError: 'Nothing was started.' }))).toMatchObject({
    status: 'failed',
    detail: 'no session took it in time',
  });
  expect(started(task('cancelled'))).toMatchObject({
    status: 'failed',
    detail: 'cancelled before a session took it',
  });
  expect(started(task('running', taken))).toMatchObject({ status: 'confirmed' });
});
