import { afterEach, expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import type {
  Conversation,
  ConversationPage,
  ConversationSearchPage,
  ConversationSelection,
  SessionId,
} from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const base = '/v1/conversations';
type Runtime = ReturnType<typeof startTestRuntime>;
function request(app: Runtime, path = '', method = 'GET', body?: unknown) {
  return fetch(new URL(base + path, app.url), {
    method,
    headers: {
      'Idempotency-Key': crypto.randomUUID(),
      'User-Agent': 'Independent test browser',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

function organize(app: Runtime, id: SessionId, input: { pinned?: boolean; archived?: boolean }) {
  return request(app, '/' + conversationId(id) + '/organization', 'PATCH', input);
}

async function walk(app: Runtime, filter = '') {
  const conversations: Conversation[] = [];
  let cursor: number | undefined;
  do {
    const page = await json<ConversationPage>(
      await request(app, `?limit=1${filter}${cursor === undefined ? '' : `&cursor=${cursor}`}`),
    );
    expect(page.conversations.length).toBeLessThanOrEqual(1);
    expect(page.nextCursor).not.toBe(cursor ?? 0);
    conversations.push(...page.conversations);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return conversations.map(({ sessionId }) => sessionId);
}

test('the oldest pinned conversation leads every one-row listing after restart', async () => {
  const options = workspace();
  let app = startTestRuntime(options);
  cleanup.push(() => app.close());
  const { cwd } = options;
  const oldest = app.store.conversations.selected(cwd)!;
  const ids = Array.from({ length: 106 }, () => app.store.create(cwd).id);
  const recent = ids.at(-1)!;
  app.store.conversations.select(cwd, recent);
  const folders = app.store.conversations.folders;
  const folder = folders.create(cwd, 'Travel');
  for (const id of [oldest, recent]) folders.move(cwd, id, folder.id);

  expect(await json<Conversation>(await organize(app, oldest, { pinned: true }))).toMatchObject({
    sessionId: oldest,
    pinned: true,
  });
  app.close();
  app = startTestRuntime(options);
  expect(await walk(app)).toEqual([oldest, ...ids.slice().reverse()]);
  expect(await walk(app, `&folderId=${folder.id}`)).toEqual([oldest, recent]);
  expect((await json<ConversationPage>(await request(app))).selectedId).toBe(
    conversationId(recent),
  );
});

test('pin and archive protect empty conversations and remain independent', async () => {
  const options = workspace();
  const app = startTestRuntime(options);
  cleanup.push(() => app.close());
  const { cwd } = options;
  const pin = app.store.conversations.selected(cwd)!;
  const start = () => request(app, '?reuseEmpty=true', 'POST').then(json<ConversationSelection>);
  expect(app.store.conversations.unused(pin)).toBe(true);
  await json(await organize(app, pin, { pinned: true }));
  const archived = (await start()).conversation.sessionId;
  expect(archived).not.toBe(pin);
  await json(await organize(app, archived, { archived: true }));
  expect((await start()).conversation.sessionId).not.toBe(archived);

  expect((await organize(app, pin, {})).status).toBe(400);
  const outside = app.store.create(cwd + '/another').id;
  expect((await organize(app, outside, { pinned: true })).status).toBe(404);

  app.store.conversations.rename(cwd, conversationId(pin), 'Same title');
  app.store.conversations.rename(cwd, conversationId(archived), 'Same title');
  const folders = app.store.conversations.folders;
  const folder = folders.create(cwd, 'Travel');
  folders.move(cwd, pin, folder.id);
  await json(await organize(app, pin, { archived: true }));
  expect(await walk(app, '&archived=true')).toEqual([archived, pin]);
  expect(await walk(app)).not.toContain(pin);

  const search = await json<ConversationSearchPage>(await request(app, '/search?q=Same+title'));
  expect(search.hits.map(({ conversation }) => conversation.sessionId)).toEqual([archived, pin]);
  expect(search.hits.every(({ conversation }) => conversation.archived)).toBe(true);

  expect(await json<Conversation>(await organize(app, pin, { archived: false }))).toMatchObject({
    sessionId: pin,
    pinned: true,
    conversationFolder: { id: folder.id },
  });
  expect(await walk(app, '&archived=true')).toEqual([archived]);
  expect((await walk(app))[0]).toBe(pin);
});

test('a pinned page cursor still advances if its anchor is archived between requests', async () => {
  const options = workspace();
  const app = startTestRuntime(options);
  cleanup.push(() => app.close());
  const { cwd } = options;
  const oldest = app.store.conversations.selected(cwd)!;
  const other = app.store.create(cwd).id;
  const newest = app.store.create(cwd).id;
  const selected = app.store.conversations.selected(cwd)!;
  const folders = app.store.conversations.folders;
  const folder = folders.create(cwd, 'Website');
  for (const id of [oldest, other, newest]) {
    folders.move(cwd, id, folder.id);
    app.store.conversations.rename(cwd, conversationId(id), 'Same title');
  }
  await json(await organize(app, oldest, { pinned: true }));
  await json(await organize(app, other, { pinned: true }));
  const list = (cursor?: number) =>
    request(
      app,
      `?folderId=${folder.id}&limit=1${cursor === undefined ? '' : `&cursor=${cursor}`}`,
    ).then(json<ConversationPage>);
  const first = await list();
  expect(first.conversations[0]?.sessionId).toBe(other);
  expect(first.nextCursor).toBeDefined();
  await json(await organize(app, other, { archived: true }));
  const second = await list(first.nextCursor);
  expect(second.conversations[0]?.sessionId).toBe(oldest);
  expect(second.nextCursor).toBeDefined();
  const last = await list(second.nextCursor);
  expect(last.conversations[0]?.sessionId).toBe(newest);
  expect(last.nextCursor).toBeUndefined();
  expect(await walk(app, `&archived=true&folderId=${folder.id}`)).toEqual([other]);
  expect(last.selectedId).toBe(conversationId(selected));
});
