import { afterEach, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentTurnInput, TaskId } from '@ovh/core/contracts';
import { rpc } from './mcp-helper';
import { closeFixtures, mailboxFixture } from './mailbox-fixture';

afterEach(closeFixtures);

const TAKE = '/ovh-sessions:ovh-take';
let requests = 1;

/** A hooked session of the agent. Claude Code asks for context, Codex for a blocked stop. */
function session(f: ReturnType<typeof mailboxFixture>, holder: string, context = true) {
  const call = async (input: Partial<AgentTurnInput>, id = ++requests, headers = f.desk) => {
    const reply = await rpc(
      f.app.url,
      'tools/call',
      { name: 'agent_turn', arguments: { holder, ...input } },
      false,
      headers,
      id,
    );
    expect(reply.error).toBeUndefined();
    const content = reply.result['content'] as { type: string; text: string }[];
    expect(content.map((block) => block.type)).toEqual(['text']);
    expect(reply.result['structuredContent']).toBeUndefined();
    return JSON.parse(content[0]!.text) as Record<string, unknown>;
  };
  const start = (turn: string, text: string) =>
    call({ event: 'start', turn, text, take: 'ovh-take', automatic: '<task-notification>' });
  const end = (turn: string, text: string, more: Partial<AgentTurnInput> = {}, id?: number) =>
    call({ event: 'end', turn, text, ...(context ? { context_event: 'Stop' } : {}), ...more }, id);
  const listen = async (turn = 'take') => {
    await start(turn, TAKE);
    return end(turn, 'Listening for tasks.');
  };
  return { call, start, end, listen };
}

/** The text a session reads, in whichever of the two forms it came. */
function handed(reply: Record<string, unknown>): string {
  const output = reply['hookSpecificOutput'] as { additionalContext: string } | undefined;
  return output?.additionalContext ?? String(reply['reason']);
}

test('a session that did not ask for tasks gets nothing', async () => {
  const f = mailboxFixture();
  const id = f.submit('wait for a session that listens');
  const desk = session(f, 'one');
  expect(await desk.start('a', 'Write the release notes')).toEqual({});
  expect(await desk.end('a', 'Done.')).toEqual({});
  expect(await desk.start('b', 'Why does /ovh:ovh-take not work?')).toEqual({});
  expect(await desk.end('b', 'It works.')).toEqual({});
  expect(f.task(id).state).toBe('queued');
});

test.each([
  ['context', true],
  ['block', false],
])('three tasks run one after another, handed over as %s', async (_form, context) => {
  const f = mailboxFixture();
  const ids = ['first work', 'second work', 'third work'].map((prompt) => f.submit(prompt));
  const desk = session(f, 'one', context);
  let reply = await desk.listen();
  expect(Object.keys(reply)).toEqual(context ? ['hookSpecificOutput'] : ['decision', 'reason']);
  for (const [index, id] of ids.entries()) {
    expect(handed(reply)).toContain(`[OVH task ${id}`);
    expect(handed(reply)).toContain(['first', 'second', 'third'][index]!);
    // The continuation keeps the turn and brings no new input.
    reply = await desk.end('take', `Answer ${index}`);
    expect(f.task(id)).toMatchObject({ state: 'completed', data: { output: `Answer ${index}` } });
  }
  expect(reply).toEqual({});
});

test('two listening sessions each answer only the task of their own conversation', async () => {
  const f = mailboxFixture();
  const first = f.submit('in the first conversation');
  await f.conversation('second');
  const second = f.submit('in the second conversation');
  const [one, two] = [session(f, 'one'), session(f, 'two')];
  // Both use the same turn and request IDs, as two programs can.
  await one.start('t', TAKE);
  await two.start('t', TAKE);
  expect(handed(await one.end('t', 'Listening.', {}, 1))).toContain(first);
  expect(handed(await two.end('t', 'Listening.', {}, 1))).toContain(second);
  await two.end('t', 'From two.', {}, 2);
  await one.end('t', 'From one.', {}, 2);
  expect(f.task(first)).toMatchObject({ state: 'completed', data: { output: 'From one.' } });
  expect(f.task(second)).toMatchObject({ state: 'completed', data: { output: 'From two.' } });
  const conversations = [first, second].map(
    (id) => (f.app.store.record(id) as { conversationId: string }).conversationId,
  );
  expect(new Set(conversations).size).toBe(2);
});

test('input of the person takes the task back, and nothing of it is kept', async () => {
  const f = mailboxFixture();
  const id = f.submit('interrupted work');
  const other = session(f, 'two');
  await other.start('x', 'private-unrelated-prompt');
  await other.end('x', 'private-unrelated-reply');
  const desk = session(f, 'one');
  await desk.listen();
  expect(await desk.start('mine', 'private-own-prompt')).toEqual({});
  expect(f.task(id)).toMatchObject({
    state: 'unknown',
    data: { output: 'The session sent no answer. It is unknown whether the work was done.' },
  });
  expect(await desk.end('mine', 'private-own-reply')).toEqual({});
  expect(await desk.end('take', 'private-late-reply')).toEqual({});
  expect(f.task(id).state).toBe('unknown');
  f.app.close();
  const files = (folder: string): string[] =>
    readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  const kept = files(f.cwd).map((path) => readFileSync(path, 'latin1'));
  expect(kept.join('')).toContain('interrupted work');
  for (const text of kept) expect(text).not.toContain('private-');
});

test('the same call again gets the same reply and never closes the next task', async () => {
  const f = mailboxFixture();
  const first = f.submit('task A');
  const second = f.submit('task B');
  const desk = session(f, 'one');
  await desk.listen();
  const reply = await desk.end('take', 'Answer for A', {}, 9000);
  expect(handed(reply)).toContain(second);
  expect(await desk.end('take', 'Answer for A', {}, 9000)).toEqual(reply);
  expect(f.task(first).state).toBe('completed');
  expect(f.task(second).state).toBe('running');
});

test('a reply of another turn answers nothing', async () => {
  const f = mailboxFixture();
  const id = f.submit('mine alone');
  const desk = session(f, 'one');
  await desk.listen();
  // The start of this turn never reached OVH.
  await desk.end('lost', 'An answer about something else.');
  expect(f.task(id).state).toBe('unknown');
  expect(f.task(id).data['output']).not.toContain('something else');
});

test('a turn that the program starts itself keeps the task', async () => {
  const f = mailboxFixture();
  const id = f.submit('long work');
  const desk = session(f, 'one');
  await desk.listen();
  const work = JSON.stringify([{ id: 'sub-agent' }]);
  expect(await desk.end('take', 'Still waiting.', { background: work })).toEqual({});
  expect(f.task(id).state).toBe('running');
  await desk.start('woken', '<task-notification>\n<task-id>sub-agent</task-id>');
  await desk.end('woken', 'Now it is done.', { background: '[]' });
  expect(f.task(id)).toMatchObject({ state: 'completed', data: { output: 'Now it is done.' } });
});

test('work that already ran when the task arrived holds no reply back', async () => {
  const f = mailboxFixture();
  const id = f.submit('beside a dev server');
  const desk = session(f, 'one');
  const server = JSON.stringify([{ id: 'dev-server' }]);
  await desk.start('take', TAKE);
  await desk.end('take', 'Listening.', { background: server });
  await desk.end('take', 'Done beside it.', { background: server });
  expect(f.task(id).state).toBe('completed');
});

test('an open question about the task holds the reply back', async () => {
  const f = mailboxFixture();
  const id = f.submit('needs a branch');
  const next = f.submit('after that');
  const desk = session(f, 'one', false);
  await desk.listen();
  const asked = await f.post('v1/messages/ask', {
    question: 'Which branch?',
    sender: 'desk',
    task_id: id,
    idempotency_key: 'branch',
  });
  expect(asked.status).toBe(200);
  expect(await desk.end('take', 'I asked which branch.')).toEqual({});
  expect(f.task(id).state).not.toBe('completed');
  expect(f.task(next).state).toBe('queued');
  const { id: question } = asked.body['message'] as { id: string };
  await f.app.messages.answer(question, 'main');
  await desk.end('take', 'Used main.');
  expect(f.task(id)).toMatchObject({ state: 'completed', data: { output: 'Used main.' } });
});

test('a held task stays answerable after a restart, a new one needs the command again', async () => {
  const f = mailboxFixture();
  const held = f.submit('held over a restart');
  const waiting = f.submit('waits on');
  const desk = session(f, 'one');
  await desk.listen();
  f.restart();
  expect(f.task(held).state).toBe('unknown');
  expect(await desk.end('take', 'Finished anyway.')).toEqual({});
  expect(f.task(held)).toMatchObject({ state: 'completed', data: { output: 'Finished anyway.' } });
  expect(f.task(waiting).state).toBe('queued');
});

test('a task left over a restart never takes the reply to a later one', async () => {
  const f = mailboxFixture();
  const left = f.submit('left over a restart');
  const next = f.submit('taken afterwards');
  const desk = session(f, 'one');
  await desk.listen('before');
  f.restart();
  await desk.listen('again');
  expect(f.task(next).state).toBe('running');
  await desk.start('woken', '<task-notification>');
  await desk.end('woken', 'Answer for the second one.');
  expect(f.task(next).state).toBe('completed');
  expect(f.task(left)).toMatchObject({ state: 'unknown', data: { output: '' } });
});

test('background work of a task holds its reply back also after a restart', async () => {
  const f = mailboxFixture();
  const id = f.submit('two sub-agents');
  const desk = session(f, 'one');
  await desk.listen();
  f.restart();
  await desk.start('woken', '<task-notification>');
  await desk.end('woken', 'One is done.', { background: JSON.stringify([{ id: 'second' }]) });
  expect(f.task(id).state).toBe('unknown');
  await desk.start('done', '<task-notification>');
  await desk.end('done', 'Both are done.', { background: '[]' });
  expect(f.task(id)).toMatchObject({ state: 'completed', data: { output: 'Both are done.' } });
});

test('applying settings keeps a session listening', async () => {
  const f = mailboxFixture();
  const desk = session(f, 'one');
  await desk.listen();
  expect((await f.post('v1/settings/capabilities/apply', {}, {})).status).toBe(200);
  const id: TaskId = f.submit('after the change');
  await desk.start('b', '<task-notification>');
  expect(handed(await desk.end('b', 'Nothing to report.'))).toContain(id);
});

test('only the token of the agent reaches the hook tool, which no list shows', async () => {
  const f = mailboxFixture();
  for (const headers of [f.desk, f.other]) {
    const list = await rpc(f.app.url, 'tools/list', {}, false, headers);
    expect(JSON.stringify(list.result['tools'])).not.toContain('agent_turn');
  }
  const refused = await rpc(
    f.app.url,
    'tools/call',
    { name: 'agent_turn', arguments: { event: 'start', holder: 'x', turn: 'a', text: TAKE } },
    false,
    f.other,
  );
  expect(refused.error).toBeDefined();
});
