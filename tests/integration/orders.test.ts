/** Drop a file, hand it to a recipient, fetch it and report, over the routes of a real server. */
import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import type {
  CanvasResult,
  DecisionEntries,
  FileDownloadTicket,
  Order,
  RecipientList,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const text = 'The heading is too small';

async function serve() {
  const options = workspace();
  const token = createToken(options, 'agent-os');
  const app = start(options);
  cleanup.push(() => app.close());
  const origin = new URL(app.url).origin;
  /** As the page of the user, or with the token of the sender. */
  const call = (method: string, path: string, body?: unknown, headers = user) =>
    fetch(new URL(path, app.url), {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const user: Record<string, string> = { origin };
  const sender: Record<string, string> = { authorization: `Bearer ${token}` };
  const json = async <T>(method: string, path: string, body?: unknown, headers = user) => {
    const response = await call(method, path, body, headers);
    expect([response.status, path]).toEqual([200, path]);
    return (await response.json()) as T;
  };
  await json('PUT', '/v1/settings/canvas', { enabled: true });
  const drop = (query: string, bytes: Uint8Array<ArrayBuffer>, headers = user) =>
    fetch(new URL(`/v1/canvas/files?${query}`, app.url), {
      method: 'POST',
      headers: { 'content-type': 'image/png', ...headers },
      body: bytes,
    });
  return { app, call, json, drop, sender };
}

test('a dropped file goes with the exact words to the recipient, which fetches and confirms it', async () => {
  const { json, drop, sender, app } = await serve();
  await json('PUT', '/v1/recipients', { recipients: [{ name: 'website-main' }] }, sender);
  expect(await json<RecipientList>('GET', '/v1/recipients')).toEqual({
    recipients: [{ name: 'website-main' }],
  });
  const dropped = (await (
    await drop('name=Screenshot.png&topic=Website', png)
  ).json()) as CanvasResult;
  expect(dropped.items).toMatchObject([
    { kind: 'file', title: 'Screenshot.png', topic: 'Website', on_canvas: true, number: 1 },
  ]);
  const send = { action: 'send', item: 1, to: 'website-main', text };
  const sent = await json<CanvasResult>('POST', '/v1/canvas/commands', send);
  expect(sent.order).toMatchObject({ by: 'user', state: 'sent' });
  const { entries } = await json<DecisionEntries>(
    'GET',
    '/v1/decisions/entries',
    undefined,
    sender,
  );
  expect(entries).toMatchObject([{ kind: 'order', text, to: 'website-main', by: 'user' }]);
  const { file_id } = entries[0]!.items![0]!;
  const ticket = await json<FileDownloadTicket>(
    'GET',
    `/v1/files/${file_id}`,
    undefined,
    sender,
  );
  const fetched = await fetch(ticket.download_url);
  expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(png);
  const report = { kind: 'confirmed', entry: entries[0]!.seq, revision: 1 };
  const path = `/v1/decisions/${sent.order!.id}/report`;
  expect(await json<Order>('POST', path, report, sender)).toMatchObject({ state: 'arrived' });
  const listed = await json<CanvasResult>('GET', '/v1/canvas');
  expect(listed.items[0]!.sent).toMatchObject({ to: 'website-main', state: 'arrived' });
  // The same over MCP: the order is read and reported with the same two tools.
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { result } = await rpc(app.url, 'tools/call', { name, arguments: args });
    return result as { isError: boolean; structuredContent: Record<string, unknown> };
  };
  expect(
    await tool('recipients_put', { recipients: [{ name: 'notes-main', area: 'Private' }] }),
  ).toMatchObject({ isError: false });
  const handed = await tool('canvas', { action: 'send', item: 1, to: 'notes-main', text });
  const { id } = handed.structuredContent['order'] as Order;
  const read = await tool('decision_read', { reply_to: 'notes-main' });
  const [entry] = (read.structuredContent as unknown as DecisionEntries).entries;
  expect(entry).toMatchObject({ id, by: 'local' });
  const done = { id, kind: 'done', entry: entry!.seq, revision: 1, text: 'Noted' };
  expect((await tool('decision_report', done)).structuredContent).toMatchObject({
    state: 'done',
    note: 'Noted',
  });
});

test('a drop is the user own, names its file and holds the byte limit', async () => {
  const { drop, sender, call } = await serve();
  expect((await drop('name=a.png', png, sender)).status).toBe(403);
  expect((await drop('', png)).status).toBe(400);
  expect((await drop('name=a.png', new Uint8Array())).status).toBe(400);
  expect((await drop('name=a.png', new Uint8Array(30 * 1024 * 1024))).status).toBe(413);
  expect((await call('PUT', '/v1/recipients', { recipients: [] })).status).toBe(403);
});
