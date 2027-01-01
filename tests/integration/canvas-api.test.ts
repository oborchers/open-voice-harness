/** The canvas over the routes and the tool of a running server. */
import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import type { CanvasResult, Snapshot } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

async function serve() {
  const options = workspace();
  const token = createToken(options, 'planner');
  const app = start(options);
  cleanup.push(() => app.close());
  const origin = new URL(app.url).origin;
  const request = (path: string, body?: unknown, headers: Record<string, string> = { origin }) =>
    fetch(new URL(path, app.url), {
      method: body === undefined ? 'GET' : path.endsWith('canvas') ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  expect((await request('/v1/settings/canvas', { enabled: true })).status).toBe(200);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { result } = await rpc(app.url, 'tools/call', { name, arguments: args });
    return result as { isError: boolean; structuredContent: Record<string, unknown> };
  };
  const { session } = (await (await request('/v1/session')).json()) as Snapshot;
  const text = async (title: string) => {
    const made = await tool('artifact_create', {
      conversation_id: session.conversationId,
      title,
      text: 'Draft',
    });
    return made.structuredContent['artifact_id'] as string;
  };
  return { app, token, request, tool, text };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

test('a new artifact waits in the inbox, and a sender opens it over REST and closes it over MCP', async () => {
  const { app, token, request, tool, text } = await serve();
  const { result } = await rpc(app.url, 'tools/list');
  expect((result['tools'] as { name: string }[]).map(({ name }) => name)).toContain('canvas');
  const ref = await text('Plan');
  const read = async (path: string, headers?: Record<string, string>) =>
    (await (await request(path, undefined, headers)).json()) as CanvasResult;
  const listed = await read('/v1/canvas', bearer(token));
  expect(listed.items).toMatchObject([{ ref, number: 1, title: 'Plan', on_canvas: false }]);

  const command = { action: 'open', item: 1 };
  const post = (body: unknown, key: string) =>
    request('/v1/canvas/commands', body, { ...bearer(token), 'idempotency-key': key });
  const first = await post(command, 'open-1');
  expect(first.status).toBe(200);
  const opened = (await first.json()) as CanvasResult;
  expect(opened.items).toMatchObject([{ number: 1, on_canvas: true }]);
  expect(await (await post(command, 'open-1')).json()).toEqual(opened);
  expect((await post({ action: 'close', item: 1 }, 'open-1')).status).toBe(409);
  expect((await post({ ...command, request_id: 'other' }, 'open-2')).status).toBe(400);
  expect((await post({ action: 'move' }, 'move-1')).status).toBe(400);

  // Over MCP a used key is a refusal that the agent reads, not a fault of the protocol.
  const keyed = { action: 'list', request_id: 'unused' };
  expect((await tool('canvas', keyed)).isError).toBe(false);
  await tool('canvas', { action: 'open', item: 1, request_id: 'open-mcp' });
  expect(await tool('canvas', { action: 'close', item: 1, request_id: 'open-mcp' })).toMatchObject({
    isError: true,
    structuredContent: { error: 'Idempotency key reused for a different request' },
  });

  // The user sees who changed what; the command of the sender is not the user's own.
  const seen = await read('/v1/canvas?since=0&class=desk');
  expect(seen.changes?.map(({ action, author }) => [action, author])).toContainEqual([
    'open',
    'planner',
  ]);

  const closed = await tool('canvas', { action: 'close', item: 1 });
  expect(closed).toMatchObject({ isError: false, structuredContent: { counts: { canvas: 0 } } });
  const refused = await tool('canvas', { action: 'close', item: 1 });
  expect(refused).toMatchObject({
    isError: true,
    structuredContent: { error: 'There is no item 1' },
  });
  expect((await read('/v1/canvas')).items).toEqual([]);
});

test('a decision waits in the inbox and leaves it when its sender withdraws it', async () => {
  const { request, tool } = await serve();
  const put = await tool('decision_put', {
    key: 'tiles',
    form: 'action',
    question: 'Order the tiles?',
  });
  const { id } = put.structuredContent['decision'] as { id: string };
  const items = async () => ((await (await request('/v1/canvas')).json()) as CanvasResult).items;
  expect(await items()).toMatchObject([{ ref: id, kind: 'decision', on_canvas: false }]);
  await tool('decision_report', { id, kind: 'closed', reason: 'withdrawn' });
  expect(await items()).toEqual([]);
});

test('a canvas command needs a credential from outside the browser', async () => {
  const { request } = await serve();
  const wrong = await request('/v1/canvas', undefined, bearer('wrong'));
  expect(wrong.status).toBe(401);
  const foreign = await request(
    '/v1/canvas/commands',
    { action: 'list' },
    { origin: 'https://foreign.example' },
  );
  expect(foreign.status).toBe(403);
});
