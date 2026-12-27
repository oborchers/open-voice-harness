import { expect, test } from 'bun:test';
import { AgentTasks, PendingInputs, StateAttention, taskText } from '@ovh/core';
import type { JsonValue, Task, TaskId } from '@ovh/core/contracts';
import { poolPeer } from './acp-pool-helper';
import { agentId } from './agent-helper';
import { clock, harness } from './helpers';
import { status } from '../../packages/agents/src/status';
import { statusArgs } from '../fixtures/tool-args';
import { taskStages } from '../../packages/server/src/ingress/trace-work';
import { Evidence } from '../../packages/server/src/ingress/trace-stage';

const finished =
  'Follow-up not accepted: the task has already finished. The addition needs a new task; none was started.';
const unknown =
  'Follow-up outcome unknown: it may or may not have reached the agent. Do not send it again.';

async function running(
  options: { steering?: boolean; operationTimeoutMs?: number } = { steering: true },
) {
  const h = harness();
  const session = h.store.resume('/steering-test');
  const peer = poolPeer(options);
  const attention = new StateAttention(() => ({ count: 0, summary: '' }));
  const inputs = new PendingInputs({
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: peer.timer.scheduler,
    attention,
  });
  const build = () =>
    new AgentTasks({
      store: h.store,
      sessionId: session.id,
      clock,
      ids: h.ids,
      inputs,
      attention,
      scheduler: peer.timer.scheduler,
      startFailure: 'The start could not be confirmed.',
    });
  const agents = build();
  agents.register('worker', agentId, peer.backend, () => peer.connect());
  const { taskId } = agents.submit('worker', taskText('Run tests'), 'one');
  await peer.settle();
  const sent = (method: string) =>
    peer.channels[0]!.sent.filter((call) => call['method'] === method);
  const stored = () => h.store.record(taskId) as Task;
  return {
    ...h,
    session,
    peer,
    agents,
    inputs,
    taskId,
    build,
    stored,
    sent,
    steered: () => sent('_session/steering'),
    canSteer: async () => agents.canSteer(await agents.status(taskId)),
    async steer(text: string) {
      const done = agents.steer(taskId, taskText(text)).then(
        () => 'accepted',
        (error: unknown) => (error as Error).message,
      );
      await peer.settle();
      return { done };
    },
    async reply(index: number, body: { result?: JsonValue; error?: JsonValue }) {
      peer.receive(0, { id: sent('_session/steering')[index]!['id'], ...body });
      await peer.settle();
    },
    followUps: () => (stored().data.followUps ?? []).map(({ text, outcome }) => [text, outcome]),
  };
}
const injected = { result: { outcome: 'injected' } };
const promptRequired = { result: { outcome: 'promptRequired', reason: 'noRunningTurn' } };

test('an agent without the extension takes nothing, and the refusal stays on the task', async () => {
  const s = await running({ steering: false });
  expect(await s.canSteer()).toBe(false);
  expect(await (await s.steer('Skip the tests')).done).toBe(
    'Follow-up not accepted: Steering unavailable for this agent.',
  );
  expect(s.steered()).toEqual([]);
  expect(s.followUps()).toEqual([['Skip the tests', 'rejected']]);
});

test('accepted text joins the running turn, which ends once with one result', async () => {
  const s = await running();
  expect(await s.canSteer()).toBe(true);
  const { done } = await s.steer('Skip the tests');
  expect(s.followUps()).toEqual([['Skip the tests', 'sending']]);
  expect(s.steered()[0]!['params']).toEqual({
    sessionId: 'session-0',
    prompt: [{ type: 'text', text: 'Skip the tests' }],
    _meta: { steering: { idleBehavior: 'promptRequired' } },
  });
  await s.reply(0, injected);
  expect(await done).toBe('accepted');
  expect(s.followUps()).toEqual([['Skip the tests', 'accepted']]);
  s.peer.update(0, 'Skipped them.');
  await s.peer.finish(0);
  expect(s.stored()).toMatchObject({ state: 'completed', data: { output: 'Skipped them.' } });
  expect(s.sent('session/prompt')).toHaveLength(1);
  expect(s.peer.events.filter((event) => event.type === 'completed')).toHaveLength(1);
  expect(s.peer.channels[0]!.closed).toBe(true);
  const steers = s.store
    .events(0)
    .filter(({ type }) => type === 'conversation.transcript')
    .filter((event) => JSON.stringify(event.data).includes('agent_steer'));
  expect(steers).toHaveLength(1);
});

for (const [name, body] of [
  ['no running turn', promptRequired],
  ['invalid request', { error: { code: -32602, message: 'No images' } }],
  ['unknown session', { error: { code: -32002, message: 'Gone' } }],
] as const)
  test(`a refusal of the agent is no acceptance: ${name}`, async () => {
    const s = await running();
    const { done } = await s.steer('Skip the tests');
    await s.reply(0, body);
    expect(await done).toStartWith('Follow-up not accepted: ');
    expect(s.followUps()).toEqual([['Skip the tests', 'rejected']]);
    expect(s.stored().state).toBe('running');
  });

for (const [name, body] of [
  ['failed outcome', { result: { outcome: 'failed' } }],
  ['a turn of its own', { result: { outcome: 'startedNewTurn' } }],
  ['internal error', { error: { code: -32603, message: 'Broke' } }],
] as const)
  test(`an answer that settles nothing stays unknown and is not repeated: ${name}`, async () => {
    const s = await running();
    const { done } = await s.steer('Skip the tests');
    await s.reply(0, body);
    expect(await done).toBe(unknown);
    expect(s.followUps()).toEqual([['Skip the tests', 'unknown']]);
    expect(s.steered()).toHaveLength(1);
    expect(s.stored().state).toBe('running');
  });

test('a lost connection and a missing answer leave the outcome unknown', async () => {
  const lost = await running();
  const first = await lost.steer('Skip the tests');
  lost.peer.channels[0]!.events.lost();
  await lost.peer.settle();
  expect(await first.done).toBe(unknown);
  expect(lost.followUps()).toEqual([['Skip the tests', 'unknown']]);
  const silent = await running();
  const second = await silent.steer('Skip the tests');
  silent.peer.timer.fireAfter(30_000);
  await silent.peer.settle();
  expect(await second.done).toBe(unknown);
  expect(silent.steered()).toHaveLength(1);
});

test('a turn that just ended refuses, names the way out and starts nothing', async () => {
  const s = await running();
  const { done } = await s.steer('Skip the tests');
  // The turn's result arrives before the answer to the follow-up.
  await s.peer.finish(0);
  expect(s.peer.channels[0]!.closed).toBe(false);
  await s.reply(0, promptRequired);
  expect(await done).toBe(finished);
  expect(s.peer.channels[0]!.closed).toBe(true);
  expect(s.followUps()).toEqual([['Skip the tests', 'rejected']]);
  expect(await (await s.steer('And the docs')).done).toBe(finished);
  expect(s.steered()).toHaveLength(1);
  expect(s.sent('session/prompt')).toHaveLength(1);
  expect(s.peer.channels).toHaveLength(1);
});

test('two follow-ups keep their order, and an open question stays open', async () => {
  const s = await running();
  s.peer.request(0);
  await s.peer.settle();
  expect(s.stored().state).toBe('waiting_input');
  const first = await s.steer('First');
  const second = await s.steer('Second');
  expect(JSON.stringify(s.steered().map((call) => call['params']))).toMatch(/First.*Second/);
  await s.reply(1, injected);
  await s.reply(0, promptRequired);
  expect(await second.done).toBe('accepted');
  expect(await first.done).toStartWith('Follow-up not accepted: ');
  expect(s.followUps()).toEqual([
    ['First', 'rejected'],
    ['Second', 'accepted'],
  ]);
  expect(s.stored().state).toBe('waiting_input');
  expect(s.inputs.list()).toHaveLength(1);
  expect(s.peer.channels[0]!.sent.some((call) => 'result' in call)).toBe(false);
});

test('status lists the start of each text, the task holds it whole, the trace shows none', async () => {
  const s = await running();
  const text = 'Secret '.repeat(100);
  const { done } = await s.steer(text);
  await s.reply(0, injected);
  await done;
  const read = (id: TaskId | null) => status({ agents: s.agents }, statusArgs(id));
  expect(await read(null)).toMatchObject({
    tasks: [{ followUps: [{ outcome: 'accepted', textTruncated: true }] }],
  });
  expect(await read(s.taskId)).toMatchObject({ followUps: [{ outcome: 'accepted', text }] });
  const stages = taskStages(s.stored(), new Evidence([]));
  expect(stages.find(({ key }) => key === 'followUp')).toEqual({
    key: 'followUp',
    label: 'follow-up',
    status: 'confirmed',
    time: clock.now(),
    detail: 'accepted by the agent',
    settled: true,
  });
  expect(JSON.stringify(stages)).not.toContain('Secret');
});

for (const [name, end] of [
  ['a running task', () => Promise.resolve()],
  ['an ended task', (s) => s.peer.finish(0)],
  ['a closed service', (s) => Promise.resolve(s.agents.close())],
] as [string, (s: Awaited<ReturnType<typeof running>>) => Promise<void>][])
  test(`a follow-up without an answer at a restart is unknown: ${name}`, async () => {
    const s = await running();
    await s.steer('Skip the tests');
    await end(s);
    const state = s.stored().state;
    s.build();
    expect(s.followUps()).toEqual([['Skip the tests', 'unknown']]);
    expect(s.stored().state).toBe(state === 'running' ? 'unknown' : state);
  });

test('a cancellation that fails later keeps what the follow-up recorded', async () => {
  const s = await running();
  let fail!: () => void;
  s.peer.backend.cancel = () =>
    new Promise((_, reject) => {
      fail = () => reject(new Error('Offline'));
    }) as unknown as 'requested';
  const { done } = await s.steer('Skip the tests');
  const cancelled = s.agents.cancel(s.taskId);
  await s.reply(0, injected);
  await done;
  fail();
  await cancelled;
  expect(s.stored().state).toBe('unknown');
  expect(s.followUps()).toEqual([['Skip the tests', 'accepted']]);
});

test('a zero operation deadline waits for the answer, an ended turn still frees its process', async () => {
  const s = await running({ steering: true, operationTimeoutMs: 0 });
  const { done } = await s.steer('Skip the tests');
  s.peer.timer.fireAfter(30_000);
  await s.peer.settle();
  expect(s.followUps()).toEqual([['Skip the tests', 'sending']]);
  await s.peer.finish(0);
  expect(s.peer.channels[0]!.closed).toBe(false);
  s.peer.timer.fireAfter(30_000);
  await s.peer.settle();
  expect(s.peer.channels[0]!.closed).toBe(true);
  expect(await done).toBe(unknown);
});
