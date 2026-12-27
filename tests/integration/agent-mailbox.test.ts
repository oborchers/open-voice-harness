import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken, listTokens, revokeToken, start } from '@ovh/server';
import { ProjectInbox, taskText } from '@ovh/core';
import type { ConversationId, TaskId } from '@ovh/core/contracts';
import { rpc } from './mcp-helper';
import { waitAgentTask } from './agent-wait';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

interface Options {
  agent?: string;
  idle?: boolean;
}
function config({ agent = '', idle = false }: Options, desk = true, sender = 'desk') {
  return `config_version=1
[auth]
mode="none"
[profile.live]
adapter="fake"
[profile.agent_jobs]
agents=${desk ? '["desk"]' : '[]'}
require_idle_voice=${idle}
[profile.strings]
agent_waits_for_session="Waits for a session."
agent_not_taken="Nothing was started."
agent_silent="{agent} has been silent."
${
  desk
    ? `[profile.agents.desk]
backend="pull"
sender="${sender}"
${agent}`
    : ''
}
`;
}
function fixture(settings: Options = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-mailbox-'))),
    home = join(cwd, 'home');
  mkdirSync(home);
  const configure = (desk = true, sender?: string) =>
    writeFileSync(join(home, 'config.toml'), config(settings, desk, sender));
  configure();
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  const options = { cwd, home, port: 0 };
  const bearer = (sender: string, submit = false) => ({
    Authorization: `Bearer ${createToken(options, sender, submit)}`,
  });
  const desk = bearer('desk');
  const other = bearer('codex', true);
  let app = start(options);
  cleanup.push(() => app.close());
  const post = async (path: string, body: object, headers: Record<string, string> = desk) => {
    const response = await fetch(app.url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const take = async (holder: string, headers = desk) => {
    const reply = await post('v1/agents/take', { holder }, headers);
    expect(reply.status).toBe(200);
    return reply.body['task'] as { task_id: TaskId; prompt: string } | null;
  };
  const report = (task_id: string, holder: string, text: string, outcome = 'completed') =>
    post('v1/agents/report', { task_id, holder, outcome, text });
  const busy = async () => {
    const response = await fetch(app.url + 'v1/settings/capabilities');
    return ((await response.json()) as { busy?: string }).busy;
  };
  const conversation = async (key: string) => {
    const response = await fetch(app.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    });
    expect(response.status).toBe(200);
    return app.store.conversations.selected(cwd)!;
  };
  return {
    get app() {
      return app;
    },
    restart(between: () => void = () => {}) {
      app.close();
      between();
      app = start(options);
    },
    cwd,
    options,
    configure,
    bearer,
    desk,
    other,
    post,
    take,
    report,
    busy,
    conversation,
    submit: (prompt: string) => app.agents.submit('desk', taskText(prompt), prompt).taskId,
    task: (id: TaskId) => app.store.record(id) as { state: string; data: Record<string, unknown> },
  };
}

test('a task waits for a session, which takes it once and answers it once', async () => {
  const f = fixture();
  const accepted = f.app.agents.submit('desk', taskText('Is the build green?'), 'build');
  expect(accepted.startState).toBe('queued');
  const id = accepted.taskId;
  expect(f.task(id).state).toBe('queued');
  expect(await f.app.agents.status(id)).toMatchObject({ statusNotice: 'Waits for a session.' });
  expect(f.task(id).data).toMatchObject({
    queuedNotice: 'Waits for a session.',
    noticePending: true,
  });
  expect(await f.busy()).toBeUndefined();
  expect(f.app.store.hasWorkingTasks(f.app.store.record(id)!.sessionId)).toBe(false);

  const taken = await f.take('one');
  expect(taken).toMatchObject({ task_id: id, agent: 'desk', prompt: 'Is the build green?' });
  expect(f.task(id)).toMatchObject({ state: 'running', data: { backendSessionId: 'one' } });
  expect(await f.take('one')).toMatchObject({ task_id: id });
  expect(await f.take('two')).toBeNull();
  expect(await f.busy()).toBe('Agent tasks are running.');

  expect((await f.report(id, 'two', 'Green.')).status).toBe(404);
  const first = await f.report(id, 'one', 'Green.');
  expect(first).toEqual({
    status: 200,
    body: { task_id: id, state: 'completed', output: 'Green.' },
  });
  expect(await f.report(id, 'one', 'Green.')).toEqual(first);
  expect((await f.report(id, 'one', 'Red.')).status).toBe(409);
  expect((await f.report(id, 'one', 'Green.', 'failed')).status).toBe(409);
  expect(await f.take('one')).toBeNull();
  const { conversationId } = f.app.store.record(id) as { conversationId: ConversationId };
  const results = f.app.store.conversations
    .page(f.cwd, conversationId, 100)
    .entries.filter((entry) => entry.toolEvent?.kind === 'agent_result');
  expect(results.map((entry) => entry.text)).toEqual(['Green.']);
});

test('two sessions taking at once get the two oldest tasks, one each', async () => {
  const f = fixture();
  const first = f.submit('first');
  const second = f.submit('second');
  const taken = await Promise.all([f.take('one'), f.take('two')]);
  expect(taken.map((task) => task?.task_id).sort()).toEqual([first, second].sort());
  expect(await f.take('three')).toBeNull();
});

test('only the one issued token of the agent may take and report', async () => {
  const f = fixture();
  const id = f.submit('secret work');
  expect((await f.post('v1/agents/take', { holder: 'one' }, f.other)).status).toBe(403);
  expect((await f.post('v1/agents/take', { holder: 'one' }, {})).status).toBe(403);
  const tools = async (headers: Record<string, string>): Promise<string[]> =>
    ((await rpc(f.app.url, 'tools/list', {}, false, headers)).result['tools'] as { name: string }[])
      .map((tool) => tool.name)
      .filter((name) => name === 'agent_take' || name === 'agent_report');
  expect(await tools(f.desk)).toEqual(['agent_take', 'agent_report']);
  expect(await tools(f.other)).toEqual([]);
  expect(await tools({})).toEqual([]);
  const denied = await rpc(
    f.app.url,
    'tools/call',
    { name: 'agent_take', arguments: { holder: 'one' } },
    false,
    f.other,
  );
  expect(denied.error).toBeDefined();
  const taken = await rpc(
    f.app.url,
    'tools/call',
    { name: 'agent_take', arguments: { holder: 'one' } },
    false,
    f.desk,
  );
  expect(taken.result).toMatchObject({ structuredContent: { task: { task_id: id } } });
  const answered = await rpc(
    f.app.url,
    'tools/call',
    {
      name: 'agent_report',
      arguments: { task_id: id, holder: 'one', outcome: 'completed', text: 'Done.' },
    },
    false,
    f.desk,
  );
  expect(answered.result).toMatchObject({ structuredContent: { state: 'completed' } });

  const second = f.bearer('desk');
  const twice = await f.post('v1/agents/take', { holder: 'one' }, f.desk);
  expect(twice.status).toBe(403);
  expect(String(twice.body['error'])).toContain('Two tokens');
  const [entry] = listTokens(f.options).filter((token) => token.sender === 'desk');
  revokeToken(f.options, entry!.id);
  const remaining = await Promise.all(
    [f.desk, second].map((headers) => f.post('v1/agents/take', { holder: 'one' }, headers)),
  );
  expect(remaining.map((reply) => reply.status).sort()).toEqual([200, 401]);
});

test('a waiting task survives a restart, a taken one becomes unknown and takes a late answer', async () => {
  const f = fixture();
  const held = f.submit('held');
  const waiting = f.submit('waiting');
  expect(await f.take('one')).toMatchObject({ task_id: held });
  f.restart();
  expect(f.task(held).state).toBe('unknown');
  expect(f.task(waiting).state).toBe('queued');
  expect(await f.busy()).toBe(undefined);
  // Neither blocks new settings, and applying them keeps both.
  expect((await f.post('v1/settings/capabilities/apply', {}, {})).status).toBe(200);
  expect(f.task(waiting).state).toBe('queued');
  expect((await f.report(held, 'one', 'Late but done.')).body).toMatchObject({
    state: 'completed',
  });
  expect(await f.take('one')).toMatchObject({ task_id: waiting, prompt: 'waiting' });
});

test('cancelling ends a waiting task at once and leaves a taken one unknown', async () => {
  const f = fixture();
  const waiting = f.submit('never taken');
  await f.app.agents.cancel(waiting);
  expect(f.task(waiting).state).toBe('cancelled');
  expect(await f.take('one')).toBeNull();
  const held = f.submit('taken');
  await f.take('one');
  await f.app.agents.cancel(held);
  expect(f.task(held).state).toBe('unknown');
  expect(await f.busy()).toBeUndefined();
  expect((await f.report(held, 'one', 'It was already done.')).body).toMatchObject({
    state: 'completed',
  });
});

test('a task nobody takes in time fails, also when the time passed while OVH was off', async () => {
  const f = fixture({ agent: 'waitTimeoutMs=200' });
  const online = f.submit('online');
  await waitAgentTask(f.app.store, online, 'failed');
  expect(f.task(online).data['startError']).toBe('Nothing was started.');
  const offline = f.submit('offline');
  f.restart(() => Bun.sleepSync(250));
  expect(await f.take('one')).toBeNull();
  expect(f.task(offline).state).toBe('failed');
});

test('the waiting time can be switched off', () => {
  const f = fixture({ agent: 'waitTimeoutMs=0' });
  const id = f.submit('patient');
  expect(f.task(id).data['mailbox']).toEqual({ sender: 'desk' });
});

test('a silent holder is reported once and the task stays taken', async () => {
  const f = fixture({ agent: 'idleTimeoutMs=100' });
  const id = f.submit('quiet');
  await f.take('one');
  await Bun.sleep(250);
  expect(f.task(id)).toMatchObject({
    state: 'running',
    data: { silenceMs: 100, silenceNotice: 'desk has been silent.' },
  });
});

test('a message of the holder about its task starts the silence over', async () => {
  const f = fixture({ agent: 'idleTimeoutMs=400' });
  const id = f.submit('talkative');
  await f.take('one');
  const tell = (text: string) =>
    f.post('v1/messages/notify', { text, priority: 'silent', sender: 'desk', task_id: id });
  for (const step of ['one', 'two', 'three']) {
    await Bun.sleep(200);
    expect((await tell(step)).status).toBe(200);
  }
  expect(f.task(id).data['silenceMs']).toBeFalsy();
  await Bun.sleep(550);
  expect(f.task(id).data['silenceMs']).toBe(400);
  await tell('back again');
  expect(f.task(id).data['silenceMs']).toBeNull();
});

test('waiting tasks do not make a sender ambiguous, and the holder writes about its task', async () => {
  const f = fixture();
  f.submit('in the first conversation');
  await f.conversation('second');
  f.submit('in the second conversation');
  const plain = await f.post('v1/messages/notify', {
    text: 'Unrelated',
    priority: 'silent',
    sender: 'desk',
  });
  expect(plain.status).toBe(200);
});

test('a token revoked while the task waits takes nothing', async () => {
  const f = fixture();
  const id = f.submit('for the new token');
  const [entry] = listTokens(f.options).filter((token) => token.sender === 'desk');
  revokeToken(f.options, entry!.id);
  expect((await f.post('v1/agents/take', { holder: 'one' }, f.desk)).status).toBe(401);
  expect(f.task(id).state).toBe('queued');
  expect(await f.take('one', f.bearer('desk'))).toMatchObject({ task_id: id });
});

test('the holder of another program’s task writes to it, and the user can read that', async () => {
  const f = fixture();
  const submitted = await f.post(
    'v1/agents/submit',
    { agent: 'desk', prompt: 'From a program', idempotency_key: 'program' },
    f.other,
  );
  expect(submitted.status).toBe(200);
  const id = submitted.body['taskId'] as TaskId;
  const before = await f.post('v1/messages/notify', {
    text: 'Too early',
    priority: 'silent',
    sender: 'desk',
    task_id: id,
  });
  expect(before.status).not.toBe(200);
  await f.take('one');
  const notice = await f.post('v1/messages/notify', {
    text: 'Halfway there',
    priority: 'silent',
    sender: 'desk',
    task_id: id,
  });
  expect(notice.status).toBe(200);
  // As the voice model reads it from another conversation: only what a sender may write.
  await f.conversation('elsewhere');
  const inbox = new ProjectInbox(f.app.messages).read({
    view: 'shared_notices',
    offset: null,
    id: null,
    topic: null,
  });
  expect(JSON.stringify(inbox)).toContain('Halfway there');
  const question = await f.post('v1/messages/ask', {
    question: 'Which branch?',
    sender: 'desk',
    task_id: id,
    idempotency_key: 'branch',
  });
  expect(question.status).toBe(200);
});

test('another program’s task waits while a call runs, if the profile asks for that', async () => {
  const f = fixture({ idle: true });
  const session = f.app.store.resume(f.cwd).id;
  f.app.store.connect(session, 'client');
  const submitted = await f.post(
    'v1/agents/submit',
    { agent: 'desk', prompt: 'After the call', idempotency_key: 'later' },
    f.other,
  );
  expect(await f.take('one')).toBeNull();
  f.app.store.voiceStatus(session, 'detached');
  expect(await f.take('one')).toMatchObject({ task_id: submitted.body['taskId'] });
});

test('an agent with open tasks cannot be removed, and its task stays readable without it', async () => {
  const f = fixture();
  const id = f.submit('keep me');
  f.configure(false);
  const refused = await f.post('v1/settings/capabilities/apply', {}, {});
  expect(refused.status).toBe(409);
  expect(String(refused.body['error'])).toContain('desk');
  // Another sender would hand the waiting task to another token.
  f.configure(true, 'somebody-else');
  expect((await f.post('v1/settings/capabilities/apply', {}, {})).status).toBe(409);
  f.configure(false);
  f.restart();
  expect(f.task(id).state).toBe('queued');
  expect(await f.app.agents.status(id)).toMatchObject({ state: 'queued' });
  await f.app.agents.cancel(id);
  expect(f.task(id).state).toBe('cancelled');
});

test('a result belongs to its own conversation, and a deleted one gets none', async () => {
  const f = fixture();
  const kept = f.submit('kept');
  const first = f.app.store.record(kept)!.sessionId;
  await f.take('one');
  const second = await f.conversation('second');
  f.app.store.connect(second, 'client');
  expect((await f.report(kept, 'one', 'For the first one.')).status).toBe(200);
  expect(f.app.store.record(kept)!.sessionId).toBe(first);
  const gone = f.submit('gone');
  const { conversationId } = f.app.store.record(gone) as { conversationId: ConversationId };
  await f.take('two');
  expect((await f.report(gone, 'two', 'Done.')).status).toBe(200);
  await f.conversation('third');
  const removed = await fetch(f.app.url + 'v1/conversations/' + conversationId, {
    method: 'DELETE',
    headers: { 'Idempotency-Key': 'delete' },
  });
  expect(removed.status).toBe(200);
  expect((await f.report(gone, 'two', 'Done.')).status).toBe(404);
});

test('two pull agents may not share one sender', () => {
  const settings = { agent: '[profile.agents.spare]\nbackend="pull"\nsender="desk"' };
  expect(() => fixture(settings)).toThrow('share the sender');
});
