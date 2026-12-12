import { expect, test } from 'bun:test';
import { AcpAdmission, admittedAgent, FakeAgent } from '@ovh/agents';
import type {
  AgentEvent,
  AgentSubmission,
  AgentAcceptance,
  AgentResult,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { agentId, submission, launch, flush } from './agent-helper';

class ObservedAgent extends FakeAgent {
  listener: ((event: AgentEvent) => void) | undefined;
  started: string[] = [];
  fail = false;
  read: ((id: AgentSubmission['taskId']) => AgentResult | Promise<AgentResult>) | undefined;
  override subscribe(listener: (event: AgentEvent) => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
  override submit(input: AgentSubmission): AgentAcceptance {
    if (this.fail) throw new Error('Failure');
    this.started.push(input.taskId);
    return super.submit(input);
  }
  override result(id: AgentSubmission['taskId']): AgentResult {
    return this.read ? (this.read(id) as AgentResult) : super.result(id);
  }
  complete(input: AgentSubmission, type: 'completed' | 'failed' | 'lost' = 'completed') {
    this.listener?.({ type, taskId: input.taskId, agentId, backendGen: 1, output: 'One result' });
  }
}
function input(index: number) {
  return {
    ...submission,
    taskId: parseId('task', `task_${String(index).padStart(26, '0')}`),
    idempotencyKey: `key-${index}`,
  };
}
function fixture(
  options: { queueLimit?: number; admission?: AcpAdmission; ready?: () => boolean } = {},
) {
  const backend = new ObservedAgent(agentId);
  const admission = options.admission ?? new AcpAdmission(1);
  const agent = admittedAgent({
    backend,
    admission,
    owner: 'worker',
    limit: 1,
    queueLimit: options.queueLimit ?? 2,
    ready: options.ready ?? (() => true),
  });
  const events: AgentEvent[] = [];
  const off = agent.subscribe((event) => events.push(event));
  return { backend, agent, admission, events, off };
}

test('non-ACP tasks defer admission, cancel while queued, preserve FIFO and release on a terminal event', async () => {
  let ready = false;
  const f = fixture({ ready: () => ready });
  const first = input(1),
    second = input(2),
    third = input(3);
  await f.agent.submit(first);
  await f.agent.submit(second);
  await flush();
  expect(f.backend.started).toHaveLength(0);
  expect(await f.agent.status(first.taskId)).toBe('queued');
  await f.agent.cancel(first.taskId);
  expect((await f.agent.result(first.taskId)).state).toBe('cancelled');
  ready = true;
  f.admission.drain();
  await flush();
  expect(f.backend.started).toEqual([second.taskId]);
  await f.agent.submit(third);
  await flush();
  expect(await f.agent.status(third.taskId)).toBe('queued');
  f.backend.complete(second);
  await flush();
  expect(f.backend.started).toEqual([second.taskId, third.taskId]);
  expect((await f.agent.result(second.taskId)).output).toBe('One result');
  expect(f.agent.listAgents()).toEqual([agentId]);
  await f.agent.startAgent(launch);
  await f.agent.attach(agentId, 'reference');
  await expectFailure(f.agent.steer(third.taskId, submission.prompt));
  await expectFailure(
    f.agent.answerRequest({
      requestId: parseId('req', 'req_' + '0'.repeat(26)),
      outcome: 'timeout',
    }),
  );
  await f.agent.cancel(third.taskId);
  expect(await f.agent.status(third.taskId)).toBe('cancel_requested');
  f.backend.complete(third, 'lost');
  expect((await f.agent.result(third.taskId)).state).toBe('unknown');
  f.off();
  f.agent.close();
});

test('non-ACP queue bounds, failed starts, missing tasks and close never launch deferred work', async () => {
  const f = fixture({ ready: () => false, queueLimit: 1 });
  const first = input(1),
    second = input(2);
  await f.agent.submit(first);
  await f.agent.submit(second);
  await flush();
  expect(await f.agent.result(second.taskId)).toMatchObject({
    state: 'failed',
    rejectionCode: 'queue_capacity',
  });
  await expectFailure(Promise.resolve(f.agent.result(input(9).taskId)));
  await expectFailure(Promise.resolve(f.agent.status(input(9).taskId)));
  await f.agent.cancel(input(9).taskId);
  f.agent.close();
  expect((await f.agent.result(first.taskId)).state).toBe('unknown');
  f.admission.drain();
  expect(f.backend.started).toHaveLength(0);
  expect(() => f.agent.submit(input(3))).toThrow('closed');
  const broken = fixture();
  broken.backend.fail = true;
  await broken.agent.submit(first);
  await flush();
  expect((await broken.agent.result(first.taskId)).state).toBe('failed');
  broken.agent.close();
});

test('non-ACP running reads cannot overwrite a newer terminal event or release another task slot', async () => {
  const f = fixture();
  const first = input(1),
    second = input(2);
  await f.agent.submit(first);
  await flush();
  await f.agent.submit(second);
  await flush();
  let done!: (value: AgentResult) => void;
  f.backend.read = () =>
    new Promise<AgentResult>((resolve) => {
      done = resolve;
    });
  const pending = f.agent.result(first.taskId);
  f.backend.complete(first);
  await flush();
  done({ taskId: first.taskId, state: 'running', output: 'Stale' });
  expect(await pending).toMatchObject({ state: 'completed', output: 'One result' });
  expect(f.backend.started).toEqual([first.taskId, second.taskId]);
  f.backend.listener?.({ type: 'progress', agentId, taskId: input(9).taskId, backendGen: 1 });
  f.backend.listener?.({ type: 'failed', agentId, taskId: second.taskId, backendGen: 2 });
  expect(await f.agent.status(second.taskId)).toBe('accepted');
  f.agent.close();
});

async function expectFailure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(Error);
}
