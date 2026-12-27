import { afterEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { ConversationPage, ConversationSelection } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const base = 'v1/conversations';
function start() {
  const options = workspace();
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel="test"\nvoice="nuri"\nresponsesModel="test"\n',
  );
  const app = startTestRuntime(options, { liveSockets: provider().factory });
  cleanup.push(() => app.close());
  const send = (path: string, body?: unknown) =>
    fetch(app.url + base + path, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return {
    app,
    send,
    /** What the start page does when its microphone button is tapped. */
    async create(query = '') {
      const response = await send(`?reuseEmpty=true${query}`);
      expect(response.status).toBe(200);
      return ((await response.json()) as ConversationSelection).conversation.id;
    },
    selected: () => conversationId(app.store.conversations.selected(options.cwd)!),
    async listed() {
      const response = await fetch(app.url + base);
      return ((await response.json()) as ConversationPage).conversations.map(({ id }) => id);
    },
  };
}
type Runtime = ReturnType<typeof start>;

/** A start that is hung up before its microphone opened: hello, then finish. */
async function abandon(f: Runtime): Promise<void> {
  const ws = new WebSocket(`${f.app.url.replace('http:', 'ws:')}v1/audio`, 'ovh.audio.v1');
  cleanup.push(() => ws.close());
  const closed = new Promise<void>((resolve) => (ws.onclose = () => resolve()));
  await new Promise<void>((resolve) => (ws.onopen = () => resolve()));
  ws.send(JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }));
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
}

test('a running call is neither selected away nor replaced for a client without a microphone', async () => {
  const f = start();
  const empty = f.selected();
  const call = await client(f.app.url, cleanup);
  const before = call.received.length;

  // Another device taps: a new conversation, and the selected one itself.
  for (const path of ['?reuseEmpty=true&', '?', `/${empty}/resume?`]) {
    const refused = await f.send(`${path}unlessCallRunning=true`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'call_running' });
  }
  expect(f.selected()).toBe(empty);
  expect(await f.listed()).toEqual([empty]);
  expect(call.ws.readyState).toBe(WebSocket.OPEN);
  expect(call.received.slice(before).filter(({ type }) => type === 'connection')).toEqual([]);

  // Its microphone is open: now the running call may go.
  expect((await f.send('?reuseEmpty=true')).status).toBe(200);
  await call.closed;
});

test('a retry of an accepted selection keeps its answer while a call runs', async () => {
  const f = start();
  const accepted = () =>
    fetch(f.app.url + base + '?reuseEmpty=true&unlessCallRunning=true', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'tap' },
    });
  const first = (await (await accepted()).json()) as ConversationSelection;
  await client(f.app.url, cleanup);
  const retry = await accepted();
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(first);
});

test('two starts hung up before the microphone leave one empty conversation', async () => {
  const f = start();
  const first = await f.create('&unlessCallRunning=true');
  await abandon(f);
  expect(await f.create('&unlessCallRunning=true')).toBe(first);
  await abandon(f);
  expect(await f.create('&unlessCallRunning=true')).toBe(first);
  expect(await f.listed()).toEqual([first]);
});

test('a conversation that got a message or a file meanwhile is not reused', async () => {
  const f = start();
  const first = await f.create();
  await abandon(f);
  const notice = await fetch(f.app.url + 'v1/messages/notify', {
    method: 'POST',
    body: JSON.stringify({
      conversation_id: first,
      text: 'The train leaves at nine.',
      sender: 'display',
      priority: 'pause',
      idempotency_key: 'note',
    }),
  });
  expect(notice.status).toBe(200);
  const second = await f.create();
  expect(second).not.toBe(first);
  await abandon(f);
  const data = Buffer.from('Packing list').toString('base64');
  const upload = await f.send(`/${second}/attachments`, {
    name: 'list.txt',
    mediaType: 'text/plain',
    data,
  });
  expect(upload.status).toBe(200);
  expect(await f.create()).not.toBe(second);
  expect(await f.listed()).toHaveLength(3);
});
