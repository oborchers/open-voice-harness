import { afterEach, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { conversationId, Tokens } from '@ovh/core';
import type { ConversationSelection, MessageView } from '@ovh/core/contracts';
import { createToken, listTokens, previewMessageAccess, setMessageAccess } from '@ovh/server';
import { digest, identity } from '../../packages/server/src/platform/runtime';
import { openDatabase } from '../../packages/server/src/platform/database';
import { createRuntimeDatabase, migrationBackups } from '../fixtures/runtime-database';
import { cleanup, launch, workspace } from './mcp-helpers';
import { post, rpc } from './mcp-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const notice = { text: 'Meeting moved.', priority: 'now', sender: 'Calendar' };
const question = { question: 'Does Tuesday work?', sender: 'Calendar' };

function rest(base: string, operation: string, bearer: string, payload: object) {
  return fetch(base + 'v1/messages/' + operation, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function command(cwd: string, home: string, args: string[]) {
  const run = Bun.spawnSync({
    cmd: [
      process.execPath,
      import.meta.dir + '/../../apps/cli/index.ts',
      'message-access',
      ...args,
      '--home',
      home,
    ],
    cwd,
  });
  expect(run.stderr.toString()).toBe('');
  expect(run.exitCode).toBe(0);
  return run.stdout.toString();
}

test('standalone messages use a granted conversation, preserve exact answer and retry ownership, and never start work', async () => {
  const options = workspace('[auth]\nmode="token"');
  const owner = createToken(options, 'Calendar');
  const principal = 'token:' + listTokens(options)[0]!.id;
  const other = createToken(options, 'Calendar', false, true);
  let runtime = launch(options);
  const target = runtime.messages.ports.sessionId;
  const id = conversationId(target);
  const notify = { ...notice, idempotency_key: 'notice' };
  const ask = { ...question, idempotency_key: 'question' };

  expect((await rest(runtime.url, 'notify', owner, notify)).status).toBe(403);
  expect((await rest(runtime.url, 'ask', other, ask)).status).toBe(403);
  expect(JSON.parse(command(options.cwd, options.home, ['preview']))).toMatchObject({
    mode: 'restricted',
    clients: expect.arrayContaining([
      {
        principal,
        name: 'Calendar',
        target: null,
        transition: 'task-only',
        restricted: 'task-only',
      },
    ]),
  });
  command(options.cwd, options.home, ['grant', principal, id]);
  expect(JSON.parse(command(options.cwd, options.home, ['preview']))).toMatchObject({
    clients: expect.arrayContaining([
      expect.objectContaining({
        principal,
        target: { conversationId: id, folder: options.cwd },
        restricted: 'conversation',
      }),
    ]),
  });
  runtime.close(); // The allowance survives reopening the state database.
  runtime = launch(options);
  const switched = await fetch(runtime.url + 'v1/conversations', { method: 'POST' });
  // This listener requires an operator for conversation creation. A token cannot change selection.
  expect(switched.status).toBe(401);

  const first = await rest(runtime.url, 'notify', owner, notify);
  expect(first.status).toBe(200);
  const view = (await first.json()) as MessageView;
  expect(view).toMatchObject({
    message: { sessionId: target, state: 'queued' },
    details: { principal, sender: 'Calendar', standalone: true },
  });
  expect((await rest(runtime.url, 'notify', other, notify)).status).toBe(403);
  expect((await rest(runtime.url, 'ask', other, ask)).status).toBe(403);
  const firstAsk = await rest(runtime.url, 'ask', owner, ask);
  expect(firstAsk.status).toBe(200);
  const asked = (await firstAsk.json()) as MessageView;
  const second = await rpc(
    runtime.url,
    'tools/call',
    { name: 'ask', arguments: { ...ask, idempotency_key: 'another' } },
    true,
    { Authorization: 'Bearer ' + owner },
  );
  expect(second.result['taskId']).not.toBe(asked.message.id);
  expect(runtime.store.snapshot(target).tasks).toHaveLength(0);
  expect(runtime.store.snapshot(target).requests.map((record) => record.kind)).toEqual([
    'input',
    'input',
  ]);
  expect(runtime.store.session(target)).toMatchObject({ clientGen: 0, providerGen: 0 });
  expect(runtime.store.messages(target).map(({ state }) => state)).toEqual([
    'queued',
    'queued',
    'queued',
  ]);

  await runtime.messages.answer(asked.message.id, 'Tuesday');
  expect(
    await (await rest(runtime.url, 'get', owner, { message_id: asked.message.id })).json(),
  ).toMatchObject({
    details: { answer: { text: 'Tuesday' } },
  });
  expect((await rest(runtime.url, 'get', other, { message_id: asked.message.id })).status).toBe(
    400,
  );
  expect(
    (
      await rpc(runtime.url, 'tasks/get', { taskId: second.result['taskId'] }, true, {
        Authorization: 'Bearer ' + owner,
      })
    ).result,
  ).toMatchObject({ status: 'working' });

  command(options.cwd, options.home, ['revoke', principal]);
  expect(
    (await rest(runtime.url, 'notify', owner, { ...notify, idempotency_key: 'new' })).status,
  ).toBe(403);
  expect((await rest(runtime.url, 'ask', owner, { ...ask, idempotency_key: 'new' })).status).toBe(
    403,
  );
  expect(await (await rest(runtime.url, 'notify', owner, notify)).json()).toMatchObject({
    message: { id: view.message.id },
  });
  expect(runtime.store.messages(target)).toHaveLength(3);
});

test('a pinned grant ignores selection and another working folder, and deletion retires its destination', async () => {
  const options = workspace();
  const token = createToken(options, 'calendar');
  const principal = 'token:' + listTokens(options)[0]!.id;
  const runtime = launch(options);
  const target = runtime.messages.ports.sessionId;
  const id = conversationId(target);
  setMessageAccess(options, principal, id);
  const changed = await fetch(runtime.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'select' },
  });
  expect(changed.status).toBe(200);
  const next = (await changed.json()) as ConversationSelection;
  expect(runtime.messages.ports.sessionId).not.toBe(target);

  const sent = await rest(runtime.url, 'notify', token, { ...notice, idempotency_key: 'pinned' });
  expect(sent.status).toBe(200);
  expect(await sent.json()).toMatchObject({ message: { sessionId: target } });
  expect(
    (await rest(runtime.url, 'notify', token, { ...notice, conversation_id: next.conversation.id }))
      .status,
  ).toBe(403);
  expect(
    (await rest(runtime.url, 'notify', token, { ...notice, only_if_active: true })).status,
  ).toBe(409);
  expect(runtime.store.messages(runtime.messages.ports.sessionId)).toHaveLength(0);

  const folder = join(options.root, 'second');
  mkdirSync(folder);
  runtime.close();
  const elsewhere = launch({ ...options, cwd: folder });
  expect(
    (await rest(elsewhere.url, 'notify', token, { ...notice, conversation_id: id })).status,
  ).toBe(403);
  expect(elsewhere.messages.list()).toHaveLength(0);
  expect(() => setMessageAccess({ ...options, cwd: folder }, principal, id)).toThrow(
    'Conversation not found',
  );
  elsewhere.close();

  const returned = launch(options);
  expect(
    (
      await fetch(returned.url + 'v1/conversations/' + id, {
        method: 'DELETE',
        headers: { 'Idempotency-Key': 'delete' },
      })
    ).status,
  ).toBe(200);
  expect(
    (await rest(returned.url, 'notify', token, { ...notice, idempotency_key: 'pinned' })).status,
  ).toBe(409);
  expect(
    (await rest(returned.url, 'notify', token, { ...notice, conversation_id: id })).status,
  ).toBe(403);
  expect((await rest(returned.url, 'notify', token, notice)).status).toBe(403);
  expect(returned.messages.list()).toHaveLength(0);
  expect(
    previewMessageAccess(options).clients.find((client) => client.principal === principal)?.target,
  ).toBeNull();
});

test('schema eight retains only its previous callers and previews the cutover without writing', async () => {
  const options = workspace(
    'state_path="legacy.sqlite"\n[auth]\nmode="token"\ntoken_env="OVH_TEST_STANDALONE_ENV"',
  );
  const path = join(options.home, 'legacy.sqlite');
  createRuntimeDatabase(path, 8).close();
  const db = openDatabase(path);
  const tokens = new Tokens(db, digest, identity);
  const old = 'fixture-original-sender-000000000001';
  const env = 'fixture-disabled-sender-000000000001';
  const oldId = tokens.register(old, 'Calendar');
  tokens.configure(env);
  tokens.configure(undefined);
  db.close();
  const before = JSON.parse(command(options.cwd, options.home, ['preview']));
  expect(before).toMatchObject({
    mode: 'transition',
    migrationPending: true,
    clients: expect.arrayContaining([
      expect.objectContaining({
        principal: 'token:' + oldId,
        transition: 'legacy',
        restricted: 'task-only',
      }),
    ]),
  });
  expect(migrationBackups(path)).toHaveLength(0);
  const fresh = createToken(options, 'Calendar', false, true);
  expect(migrationBackups(path)).toHaveLength(1);
  process.env['OVH_TEST_STANDALONE_ENV'] = env;
  cleanup.push(() => {
    delete process.env['OVH_TEST_STANDALONE_ENV'];
  });
  const runtime = launch(options);
  expect((await rest(runtime.url, 'notify', old, notice)).status).toBe(200);
  expect(
    (await rest(runtime.url, 'ask', fresh, { ...question, idempotency_key: 'new' })).status,
  ).toBe(403);
  expect((await rest(runtime.url, 'notify', env, notice)).status).toBe(403);

  command(options.cwd, options.home, ['mode', 'restricted']);
  expect((await rest(runtime.url, 'notify', old, notice)).status).toBe(403);
  command(options.cwd, options.home, ['mode', 'transition']);
  expect((await rest(runtime.url, 'notify', old, notice)).status).toBe(200);
  expect((await rest(runtime.url, 'notify', fresh, notice)).status).toBe(403);
  command(options.cwd, options.home, ['revoke', 'token:' + oldId]);
  expect((await rest(runtime.url, 'notify', old, notice)).status).toBe(403);
  expect(runtime.messages.list()).toHaveLength(2);
});

test('a fresh anonymous client has no standalone return path', async () => {
  const runtime = launch(workspace());
  const denied = await post(runtime.url, 'tools/call', {
    name: 'ask',
    arguments: { ...question, idempotency_key: 'anon' },
  });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({
    error: { message: expect.stringContaining('Standalone messages require') },
  });
  expect(runtime.messages.list()).toHaveLength(0);
});
