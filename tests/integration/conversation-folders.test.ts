import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  Conversation,
  ConversationFolder,
  ConversationFolderPage,
  ConversationPage,
  ConversationSearchPage,
  ConversationSelection,
  ConversationView,
  Session,
  SessionId,
} from '@ovh/core/contracts';
import { createToken, listTokens } from '@ovh/server';
import { migrations } from '../../packages/core/src/migrations';
import { startTestRuntime } from '../fixtures/runtime';
import { createRuntimeDatabase, migrationBackups } from '../fixtures/runtime-database';
import { cleanup, launch, workspace } from './mcp-helpers';
import { client } from './live-tool-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const conversations = '/v1/conversations';
const folders = `${conversations}/folders`;
type Runtime = ReturnType<typeof launch>;
const history = (id: SessionId) => `${conversations}/${conversationId(id)}`;

function request(
  app: Runtime,
  path: string,
  method = 'GET',
  body?: unknown,
  key: string = crypto.randomUUID(),
) {
  return fetch(new URL(path, app.url), {
    method,
    headers: { 'Idempotency-Key': key },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

async function createFolder(app: Runtime, name: string) {
  return json<ConversationFolder>(await request(app, folders, 'POST', { name }));
}

async function move(app: Runtime, id: SessionId, folderId: number | null) {
  return json<Conversation>(await request(app, `${history(id)}/folder`, 'PUT', { folderId }));
}

test('creates an independent display folder without changing the selected session', async () => {
  const options = workspace();
  const app = launch(options);
  const selected = app.store.conversations.selected(options.cwd)!;
  const folder = await createFolder(app, options.cwd);
  expect(folder.name).toBe(options.cwd);
  expect(await move(app, selected, folder.id)).toMatchObject({
    id: conversationId(selected),
    conversationFolder: folder,
  });
  expect(app.store.conversations.selected(options.cwd)).toBe(selected);

  // An explicitly filed, empty conversation is kept when starting a new one.
  const next = await json<ConversationSelection>(
    await request(app, `${conversations}?reuseEmpty=true`, 'POST'),
  );
  expect(next.conversation.sessionId).not.toBe(selected);
  expect(
    (await json<ConversationView>(await request(app, history(selected)))).conversation
      .conversationFolder,
  ).toEqual(folder);
});

test('same-title conversations keep their identity, search position and selected call when organized', async () => {
  const options = workspace();
  let app = startTestRuntime(options);
  const selected = app.store.conversations.selected(options.cwd)!;
  const other = (await json<ConversationSelection>(await request(app, conversations, 'POST')))
    .conversation.sessionId;
  for (const id of [selected, other]) {
    app.store.conversations.rename(options.cwd, conversationId(id), 'Website draft');
    app.store.transcript(id, {
      role: 'user',
      text: `Shared phrase in ${id}`,
      origin: 'typed',
      hearing: 'received',
    });
  }
  const folder = await createFolder(app, options.cwd);
  try {
    await json<ConversationSelection>(await request(app, `${history(selected)}/resume`, 'POST'));
    const call = await client(app.url, []);
    try {
      const current = app.store.session(selected);
      await move(app, selected, folder.id);
      await move(app, other, folder.id);
      const renamed = await json<ConversationFolder>(
        await request(app, `${folders}/${folder.id}`, 'PATCH', { name: ' Website  ' }),
      );
      expect(renamed).toEqual({ id: folder.id, name: 'Website' });
      const first = await json<ConversationPage>(
        await request(app, `${conversations}?folderId=${folder.id}&limit=1`),
      );
      expect(first.conversations.map(({ sessionId }) => sessionId)).toEqual([other]);
      const next = await json<ConversationPage>(
        await request(
          app,
          `${conversations}?folderId=${folder.id}&limit=1&cursor=${first.nextCursor}`,
        ),
      );
      expect(next.conversations.map(({ sessionId }) => sessionId)).toEqual([selected]);

      const removed = await move(app, other, null);
      expect(removed).not.toHaveProperty('conversationFolder');
      expect((await request(app, `${folders}/${folder.id}`, 'DELETE')).status).toBe(409);
      const search = `${conversations}/search?q=shared%20phrase&limit=1`;
      const a = await json<ConversationSearchPage>(await request(app, search));
      const b = await json<ConversationSearchPage>(
        await request(app, `${search}&cursor=${a.nextCursor}`),
      );
      expect(a.hits.map(({ conversation }) => conversation)).toEqual([removed]);
      const hit = b.hits[0]!;
      expect(hit.conversation).toMatchObject({
        sessionId: selected,
        conversationFolder: renamed,
        title: 'Website draft',
      });
      const view = await json<ConversationView>(await request(app, history(selected)));
      expect(view.entries.find(({ sequence }) => sequence === hit.sequence)?.text).toBe(
        `Shared phrase in ${selected}`,
      );
      expect(app.store.conversations.selected(options.cwd)).toBe(selected);
      expect(app.store.session(selected)).toEqual(current);
      expect(call.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      call.ws.close();
      await call.closed;
    }
    app.close();
    app = startTestRuntime(options);
    expect((await json<ConversationFolderPage>(await request(app, folders))).folders).toEqual([
      { id: folder.id, name: 'Website' },
    ]);
    const list = await json<ConversationPage>(await request(app, conversations));
    expect(list.conversations).toMatchObject([
      { sessionId: other, title: 'Website draft' },
      {
        sessionId: selected,
        title: 'Website draft',
        conversationFolder: { id: folder.id, name: 'Website' },
      },
    ]);
    expect(list.conversations[0]?.conversationFolder).toBeUndefined();
    await move(app, selected, null);
    expect(
      await json<ConversationFolder>(await request(app, `${folders}/${folder.id}`, 'DELETE')),
    ).toEqual({ id: folder.id, name: 'Website' });
    expect(
      (await json<ConversationPage>(await request(app, conversations))).conversations,
    ).toHaveLength(2);
  } finally {
    app.close();
  }
});

test('folder keys and message grants stay scoped to the real working folder', async () => {
  const options = workspace();
  const outside = join(options.root, 'outside');
  mkdirSync(outside);
  let app = startTestRuntime(options);
  try {
    const selected = app.store.conversations.selected(options.cwd)!;
    const token = createToken(options, 'folder-fixture');
    const sender = listTokens(options).find(({ sender }) => sender === 'folder-fixture')!;
    const principal = `token:${sender.id}`;
    app.store.messageAccess.set(principal, selected);
    const first = await createFolder(app, 'Shared name');
    await move(app, selected, first.id);
    expect(app.store.messageAccess.target(principal)).toEqual({
      sessionId: selected,
      folder: options.cwd,
    });
    const forbidden = await fetch(new URL(folders, app.url), {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(forbidden.status).toBe(403);
    app.close();
    app = startTestRuntime({ ...options, cwd: outside });
    const other = app.store.conversations.selected(outside)!;
    const second = await createFolder(app, first.name);
    expect(second.id).not.toBe(first.id);
    expect((await json<ConversationFolderPage>(await request(app, folders))).folders).toEqual([
      second,
    ]);
    expect((await request(app, `${conversations}?folderId=${first.id}`)).status).toBe(404);
    expect(
      (await request(app, `${history(other)}/folder`, 'PUT', { folderId: first.id })).status,
    ).toBe(404);
    expect(
      (await request(app, `${history(selected)}/folder`, 'PUT', { folderId: second.id })).status,
    ).toBe(404);
    expect(
      (await request(app, `${folders}/${first.id}`, 'PATCH', { name: 'Foreign' })).status,
    ).toBe(404);
    expect((await request(app, `${folders}/${first.id}`, 'DELETE')).status).toBe(404);
    expect(app.store.messageAccess.target(principal)).toEqual({
      sessionId: selected,
      folder: options.cwd,
    });
  } finally {
    app.close();
  }
});

test('validates names and paginates folders while replaying creation and deletion safely', async () => {
  const app = launch(workspace());
  const first = await json<ConversationFolder>(
    await request(app, folders, 'POST', { name: 'First' }, 'first'),
  );
  expect(
    await json<ConversationFolder>(await request(app, folders, 'POST', { name: 'First' }, 'first')),
  ).toEqual(first);
  expect((await request(app, folders, 'POST', { name: 'Different' }, 'first')).status).toBe(409);
  expect((await request(app, folders, 'POST', { name: '  ' })).status).toBe(400);
  expect((await request(app, folders, 'POST', { name: '🤍'.repeat(121) })).status).toBe(400);
  expect((await request(app, folders, 'POST', { name: 'First' })).status).toBe(409);
  const second = await createFolder(app, 'Second');
  expect((await request(app, `${folders}/${second.id}`, 'PATCH', { name: 'First' })).status).toBe(
    409,
  );
  const page = await json<ConversationFolderPage>(await request(app, `${folders}?limit=1`));
  expect(page).toEqual({ folders: [second], nextCursor: second.id });
  expect(
    await json<ConversationFolderPage>(
      await request(app, `${folders}?limit=1&cursor=${page.nextCursor}`),
    ),
  ).toEqual({ folders: [first] });
  const path = `${folders}/${first.id}`;
  expect(
    await json<ConversationFolder>(await request(app, path, 'DELETE', undefined, 'delete')),
  ).toEqual(first);
  expect(
    await json<ConversationFolder>(await request(app, path, 'DELETE', undefined, 'delete')),
  ).toEqual(first);
});

function seedVersionNine(path: string, folder: string) {
  const first = parseId('ses', 'ses_00000000000000000000000001');
  const second = parseId('ses', 'ses_00000000000000000000000002');
  using db = createRuntimeDatabase(path, 9);
  for (const id of [first, second]) {
    const session: Session = {
      id,
      conversationId: conversationId(id),
      folder,
      state: 'created',
      clientGen: 0,
      providerGen: 0,
      backendGen: 0,
      playbackEpoch: 0,
    };
    db.query('INSERT INTO sessions VALUES(?,?,?)').run(id, folder, JSON.stringify(session));
    const time = '2026-12-10T12:00:00Z';
    db.query(
      'INSERT INTO conversations(session_id,title,created_at,activity_at,title_state) VALUES(?,?,?,?,?)',
    ).run(id, id === first ? 'Saved draft' : '', time, time, id === first ? 'manual' : null);
  }
  db.query('INSERT INTO selected_conversations VALUES(?,?)').run(folder, first);
  return { first, second };
}

test('migration creates a version 9 backup and preserves named and empty conversations', async () => {
  const options = workspace();
  const state = join(options.home, 'state');
  mkdirSync(state);
  const path = join(state, 'runtime.sqlite');
  const { first, second } = seedVersionNine(path, options.cwd);
  const app = launch(options);
  const old = migrationBackups(path);
  expect(old).toHaveLength(1);
  using backup = new Database(old[0], { readonly: true });
  using upgraded = new Database(path, { readonly: true });
  expect(backup.query('PRAGMA user_version').get()).toEqual({ user_version: 9 });
  expect(upgraded.query('PRAGMA user_version').get()).toEqual({
    user_version: migrations.at(-1)!.version,
  });
  const columns = 'SELECT session_id,title,title_state FROM conversations ORDER BY ordinal';
  expect(upgraded.query(columns).all()).toEqual(backup.query(columns).all());
  const list = await json<ConversationPage>(await request(app, conversations));
  expect(list.selectedId).toBe(conversationId(first));
  expect(list.conversations).toMatchObject([
    { sessionId: second, title: 'New conversation' },
    { sessionId: first, title: 'Saved draft', titleSource: 'manual' },
  ]);
  expect(list.conversations.every((entry) => !entry.conversationFolder)).toBe(true);
  const folder = await createFolder(app, 'Recovered project');
  expect(await move(app, second, folder.id)).toMatchObject({
    sessionId: second,
    conversationFolder: folder,
  });
  expect(await move(app, first, folder.id)).toMatchObject({
    sessionId: first,
    title: 'Saved draft',
    conversationFolder: folder,
  });
});
