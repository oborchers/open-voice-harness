import { afterEach, expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import type {
  ConversationSearchPage,
  InboxDetail,
  InboxPage,
  MessageView,
} from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { rpc } from './mcp-helper';
import { cleanup, launch, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const subject = {
  topic: 'Kitchen renovation',
  context: 'We are picking tiles; the floor tiles are ordered.',
};

function peer() {
  const options = workspace();
  const headers = { Authorization: `Bearer ${createToken(options, 'planner')}` };
  const app = launch(options);
  const request = (path: string, body?: object) =>
    fetch(new URL(path, app.url), {
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  const tool = async (name: string, args: object) => {
    const reply = await rpc(app.url, 'tools/call', { name, arguments: args }, false, headers);
    return {
      ...reply,
      view: reply.result?.['structuredContent'] as MessageView,
      failed: Boolean(reply.error) || reply.result?.['isError'] === true,
    };
  };
  return { app, request, tool, local: (path: string) => fetch(new URL(path, app.url)) };
}

test('MCP and REST accept topic and context, and every read returns them', async () => {
  const { app, request, tool, local } = peer();
  const asked = await tool('ask', {
    question: 'Which wall tiles?',
    idempotency_key: 'walls',
    ...subject,
  });
  expect(asked.view.details).toMatchObject(subject);
  const posted = await request('/v1/messages/notify', {
    text: 'The tiler comes Monday.',
    sender: 'planner',
    priority: 'silent',
    ...subject,
  });
  expect(posted.status).toBe(200);
  const notice = (await posted.json()) as MessageView;
  expect(notice.details).toMatchObject(subject);
  for (const { message } of [asked.view, notice]) {
    const got = await tool('messages/get', { message_id: message.id });
    expect(got.view.details).toMatchObject(subject);
    const rest = await request('/v1/messages/get', { message_id: message.id });
    expect(((await rest.json()) as MessageView).details).toMatchObject(subject);
  }
  for (const kind of ['question', 'notice']) {
    const page = (await (await local(`/v1/inbox?kind=${kind}`)).json()) as InboxPage;
    expect(page.items).toEqual([expect.objectContaining(subject)]);
    const detail = await local(`/v1/inbox/${page.items[0]!.id}?offset=0`);
    expect(((await detail.json()) as InboxDetail).item).toMatchObject(subject);
  }
  const id = conversationId(app.messages.ports.sessionId);
  const history = (await (await local(`/v1/conversations/${id}`)).json()) as {
    entries: object[];
  };
  expect(history.entries).toEqual([
    expect.objectContaining(subject),
    expect.objectContaining(subject),
  ]);
  // The search reads what the user and the assistant said, not messages of other senders.
  for (const q of ['tiler', 'Kitchen']) {
    const found = await local(`/v1/conversations/search?q=${q}`);
    expect(((await found.json()) as ConversationSearchPage).hits).toEqual([]);
  }
});

test('messages without the fields carry none of them', async () => {
  const { tool, local } = peer();
  const asked = await tool('ask', { question: 'Which wall tiles?', idempotency_key: 'walls' });
  const sent = await tool('notify', { text: 'The tiler comes Monday.', priority: 'silent' });
  const pages = await Promise.all(
    ['question', 'notice'].map(async (kind) => (await local(`/v1/inbox?kind=${kind}`)).json()),
  );
  for (const value of [asked.view.details, sent.view.details, ...pages]) {
    expect(JSON.stringify(value)).not.toContain('"topic"');
    expect(JSON.stringify(value)).not.toContain('"context"');
  }
});

test('MCP and REST reject a long or multiline value and a changed topic under one key', async () => {
  const { request, tool } = peer();
  const rest = {
    notify: { text: 'Done.', sender: 'planner', priority: 'silent' },
    ask: { question: 'Go?', sender: 'planner', idempotency_key: 'go' },
  };
  const mcp = {
    notify: { text: 'Done.', priority: 'silent' },
    ask: { question: 'Go?', idempotency_key: 'go' },
  };
  for (const name of ['notify', 'ask'] as const) {
    for (const bad of [
      { topic: 'a'.repeat(81) },
      { topic: 'two\nlines' },
      { context: 'a'.repeat(301) },
      { context: 'two\nlines' },
    ]) {
      expect((await tool(name, { ...mcp[name], ...bad })).failed).toBe(true);
      expect((await request(`/v1/messages/${name}`, { ...rest[name], ...bad })).status).toBe(400);
    }
  }
  const keyed = { ...rest.notify, idempotency_key: 'done', ...subject };
  const first = await request('/v1/messages/notify', keyed);
  const again = await request('/v1/messages/notify', keyed);
  expect(await again.json()).toEqual(await first.json());
  const other = await request('/v1/messages/notify', { ...keyed, topic: 'Bathroom' });
  expect(other.status).toBe(409);
  expect((await tool('ask', { ...mcp.ask, ...subject })).failed).toBe(false);
  expect((await tool('ask', { ...mcp.ask, ...subject, topic: 'Bathroom' })).failed).toBe(true);
});
