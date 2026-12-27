import { expect, test } from 'bun:test';
import type { Event, Record as StateRecord } from '@ovh/core/contracts';
import { linkOf, type WorkStore } from '../../packages/server/src/bootstrap/telemetry-links';
import { dispatchAttempt, stageFacts } from '../../packages/server/src/bootstrap/telemetry-stages';

const id = (kind: string, n = 1) => `${kind}_${String(n).padStart(26, '0')}`;
const now = '2026-12-10T12:00:00.000Z';
const before = '2026-12-10T11:00:00.000Z';
const event = (type: string, data: unknown, time = now) =>
  ({ type, data, time }) as unknown as Event;
const facts = (type: string, data: unknown) =>
  stageFacts(event(type, data)).map(({ name, stage, failed }) =>
    [name, stage, ...(failed ? ['failed'] : [])].join(' '),
  );
const record = (ref: string, state: string, data: unknown) =>
  facts('record.changed', { id: ref, state, data });
const remote = (task: object) => record(id('call'), 'succeeded', { remoteTask: task });

test('a remote task names its receipt, its questions and its end, each only when reached', () => {
  const task = { taskId: 'remote', state: 'working', changedAt: now };
  expect(remote(task)).toEqual(['tool.accepted accepted']);
  expect(remote({ ...task, polls: 1 })).toEqual([]);
  expect(remote({ ...task, retries: 1 })).toEqual([]);
  expect(remote({ ...task, taskId: undefined })).toEqual([]);
  expect(remote({ ...task, state: 'input_required' })).toEqual(['task.input_required waiting']);
  expect(remote({ ...task, state: 'input_required', changedAt: before })).toEqual([]);
  expect(remote({ ...task, state: 'input_required', taskId: undefined })).toEqual([]);
  expect(remote({ ...task, state: 'failed' })).toEqual(['task.failed finished failed']);
  expect(remote({ ...task, state: 'expired' })).toEqual(['task.expired finished failed']);
  expect(remote({ ...task, state: 'cancelled' })).toEqual(['task.cancelled finished']);
  expect(remote({ ...task, state: 'dispatching' })).toEqual([]);
  expect(remote({})).toEqual([]);
});

test('an agent task names what its record proves', () => {
  const task = (state: string, data: object = {}) => record(id('task'), state, data);
  expect(task('starting')).toEqual(['task.submitted submitted']);
  expect(task('starting', { createdAt: now, backendSessionId: 'session' })).toEqual([]);
  expect(task('running')).toEqual([]);
  expect(task('running', { startState: 'confirmed' })).toEqual(['task.running agentStarted']);
  expect(task('waiting_input')).toEqual(['task.input_required waiting']);
  expect(task('failed', { finishedAt: now })).toEqual(['task.failed agentFinished failed']);
  expect(task('cancelled')).toEqual(['task.cancelled agentFinished']);
  expect(task('unknown', { finishedAt: before })).toEqual([]);
  expect(task('queued')).toEqual([]);
});

test('messages, attempts and receipts carry only known IDs and fixed words', () => {
  const message = (data: object, state = 'queued') => record(id('msg'), state, data);
  expect(message({ createdAt: now, type: 'ask' })).toEqual(['message.queued queued']);
  expect(message({ createdAt: before })).toEqual([]);
  expect(message({ createdAt: now }, 'accepted')).toEqual([]);
  expect(record(id('att'), 'interrupted', { interruptionReason: 'user' })).toEqual([
    'delivery.interrupted announced',
  ]);
  expect(record(id('att'), 'interrupted', {})).toEqual([]);
  expect(record(id('att'), 'accepted', {})).toEqual([]);
  expect(record('something', 'queued', {})).toEqual([]);
  expect(facts('live.injectSent', { ids: [id('att'), 'envelope'] })).toEqual([
    'delivery.handed_to_page announcementAcceptedPage',
  ]);
  expect(facts('live.injectSent', {})).toEqual([]);
  expect(facts('live.injectAck', { id: 'envelope' })).toEqual([]);
  const result = { resultId: id('call'), outcome: 'dropped' };
  expect(facts('live.toolResultDelivery', result)).toEqual(['result.dropped resultSent failed']);
  expect(facts('live.toolResultDelivery', { ...result, outcome: 'CANARY' })).toEqual([]);
  expect(facts('live.task_result_context', { callId: id('call'), accepted: false })).toEqual([
    'result.handoff_failed context failed',
  ]);
  expect(facts('live.task_result_context', { accepted: true })).toEqual([]);
  expect(facts('content.fetched', { callId: id('call') })).toEqual([]);
  expect(
    facts('content.fetched', {
      callId: id('call'),
      items: [{ id: id('call') }, { id: id('call', 2) }, null],
    }),
  ).toEqual(['result.fetched fetched']);
  expect(facts('other', null)).toEqual([]);
  expect(stageFacts(event('live.injectAck', { id: id('att') }, 'never'))).toEqual([]);
});

test('a dispatch keeps only a well formed span ID and a known delivery', () => {
  const sent = (data: object) =>
    dispatchAttempt(event('mcp.observation', { callId: id('call'), phase: 'call', ...data }));
  expect(sent({ reason: 'dispatch_started' })?.id).toBe(id('call'));
  expect(sent({ reason: 'timeout', delivery: 'unknown', spanId: 'CANARY' })?.step).toMatchObject({
    failed: true,
  });
  expect(sent({ reason: 'timeout' })).toBeUndefined();
  expect(sent({ reason: 'timeout', callId: 'CANARY' })).toBeUndefined();
  expect(dispatchAttempt(event('mcp.observation', {}, 'never'))).toBeUndefined();
});

test('a message links to the call or task it is about, and to nothing else', () => {
  const stored = new Map<string, unknown>([
    [id('msg', 1), { originId: id('call') }],
    [id('msg', 2), { requestId: 'req_1' }],
    [id('msg', 3), {}],
    ['req_1', { input: { taskId: id('task') } }],
    [id('msg', 4), { requestId: 'req_2' }],
    [id('att', 1), { messageId: id('msg', 2) }],
    [id('att', 2), {}],
    [id('att', 3), { messageId: id('msg', 3) }],
  ]);
  const store = {
    record: (ref: string) => ({ data: stored.get(ref) }) as unknown as StateRecord,
    calls: () => [],
  } as WorkStore;
  expect(linkOf(store, id('msg', 1))).toEqual({ root: id('call'), message: id('msg', 1) });
  expect(linkOf(store, id('msg', 3))).toBeUndefined();
  expect(linkOf(store, id('msg', 4))).toBeUndefined();
  expect(linkOf(store, id('att', 1))).toEqual({
    root: id('task'),
    message: id('msg', 2),
    attempt: id('att', 1),
  });
  expect(linkOf(store, id('att', 2))).toBeUndefined();
  expect(linkOf(store, id('att', 3))).toBeUndefined();
});
