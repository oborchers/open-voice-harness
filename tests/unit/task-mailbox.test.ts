import { expect, test } from 'bun:test';
import { PullAgent } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type { PendingInput, Task } from '@ovh/core/contracts';
import { TaskMailbox } from '../../packages/core/src/agent-task/mailbox';
import { MailboxQueries } from '../../packages/core/src/agent-task/mailbox-queries';

const id = parseId('task', 'task_01M00000000000000000000000');
const options = { sender: 'desk', waitMs: 1000, silenceMs: 500 };
const taker = { sender: 'desk', token: 'token:one' };

/** A mailbox over one stored task, without profile texts and with a clock the test moves. */
function fixture() {
  let now = Date.parse('2026-01-01T00:00:00Z');
  const timers = new Map<number, () => void>();
  let sequence = 0;
  const pending: PendingInput[] = [];
  let task = { id, state: 'starting', data: { agent: 'desk', title: 'Work' } } as unknown as Task;
  const ports = {
    clock: { now: () => new Date(now).toISOString() },
    scheduler: {
      after: (_delay: number, run: () => void) => {
        const key = ++sequence;
        timers.set(key, run);
        return () => void timers.delete(key);
      },
    },
    inputs: { list: () => pending, expireTask: () => {} },
    attention: { ready: () => {} },
  } as unknown as ConstructorParameters<typeof TaskMailbox>[0];
  const mailbox = new TaskMailbox(ports, {
    task: () => task,
    write: (_id, state, data) => {
      task = { ...task, state, data };
    },
  });
  return {
    mailbox,
    pending,
    timers,
    task: () => task,
    pass: (ms: number) => {
      now += ms;
    },
    fire: () => {
      const due = [...timers];
      timers.clear();
      for (const [, run] of due) run();
    },
  };
}

test('a waiting task expires only when its time has passed', () => {
  const f = fixture();
  f.mailbox.accept(id, options);
  f.fire();
  expect(f.task().state).toBe('queued');
  f.mailbox.watch(id);
  f.pass(1000);
  f.fire();
  expect(f.task()).toMatchObject({ state: 'failed', data: { startError: '' } });
  expect(f.mailbox.take(id, 'one', taker, 500)).toBe(false);
  f.mailbox.watch(id);
});

test('without deadlines nothing is scheduled', () => {
  const f = fixture();
  f.mailbox.accept(id, { ...options, waitMs: 0 });
  expect(f.mailbox.take(id, 'one', taker, 0)).toBe(true);
  f.mailbox.heard(id, 0);
  expect(f.timers.size).toBe(0);
});

test('silence is reported after the last sign of the holder, and not while it asks', () => {
  const f = fixture();
  f.mailbox.accept(id, options);
  f.mailbox.heard(id, 500);
  expect(f.mailbox.take(id, 'one', taker, 500)).toBe(true);
  f.pending.push({ taskId: id } as PendingInput);
  f.fire();
  expect(f.task().data['silenceMs']).toBeUndefined();
  f.pending.length = 0;
  f.fire();
  expect(f.task().data).toMatchObject({ silenceMs: 500, silenceNotice: '' });
  f.mailbox.heard(id, 500);
  expect(f.task().data['silenceMs']).toBeNull();
  f.mailbox.report(id, 'unknown', 'Lost.');
  f.mailbox.report(id, 'unknown', 'Lost.');
  f.mailbox.cancel(id);
  expect(f.task().state).toBe('unknown');
  f.mailbox.report(id, 'failed', 'It failed.');
  expect(() => f.mailbox.report(id, 'completed', 'No.')).toThrow('another result');
  f.mailbox.stop();
  expect(f.timers.size).toBe(0);
});

test('a silence timer that outlives the running state says nothing', () => {
  const f = fixture();
  f.mailbox.accept(id, options);
  f.mailbox.take(id, 'one', taker, 500);
  const [late] = [...f.timers.values()];
  f.mailbox.cancel(id);
  late!();
  expect(f.task().data['silenceMs']).toBeUndefined();
  f.mailbox.cancel(id);
  f.mailbox.stop();
});

test('a task without its stored text is an error', () => {
  const db = { query: () => ({ get: () => null }) };
  const queries = new MailboxQueries(
    db as unknown as ConstructorParameters<typeof MailboxQueries>[0],
  );
  expect(() => queries.prompt(parseId('ses', 'ses_01M00000000000000000000000'), id)).toThrow(
    'Task text is missing',
  );
});

test('a pull agent runs, steers and answers nothing itself', async () => {
  const agent = parseId('agt', 'agt_01M00000000000000000000000');
  const backend = new PullAgent(agent);
  await backend.startAgent();
  await backend.attach();
  backend.subscribe(() => {})();
  expect(backend.listAgents()).toEqual([agent]);
  expect(() => backend.submit()).toThrow('takes these tasks itself');
  await expect(backend.steer()).rejects.toThrow('Steering unavailable');
  await expect(backend.answerRequest({} as never)).rejects.toThrow('No request');
  expect(backend.status(id)).toBe('unknown');
  expect(backend.result(id)).toEqual({ taskId: id, state: 'unknown', output: '' });
  expect(backend.cancel()).toBe('requested');
  backend.close();
});
