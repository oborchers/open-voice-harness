import { afterEach, expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import type {
  ConversationSelection,
  ConversationView,
  ExternalEnvelope,
  MessageView,
  WebhookNoticeReceipt,
} from '@ovh/core/contracts';
import { createToken, listTokens, revokeToken, setMessageAccess } from '@ovh/server';
import { grantFixtureMessages, previousMessageRouting } from '../fixtures/message-access';
import { startTestRuntime } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';
import { cleanup, outcome, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const webhook = '/v1/webhooks/notify';
const source = 'Report monitor';
const event = { event_id: 'report-8', text: 'Operations says: The analysis is ready.' };

function setup(profile = '') {
  const options = workspace(profile);
  const peer = provider();
  let modelCalls = 0;
  let runtime: ReturnType<typeof startTestRuntime>;
  const restart = () => {
    runtime?.close();
    runtime = startTestRuntime(options, {
      liveSockets: peer.factory,
      textModel: {
        turn() {
          modelCalls++;
          return Promise.reject(new Error('Unexpected text model call'));
        },
      },
    });
  };
  restart();
  cleanup.push(() => runtime.close());
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, runtime.url), init);
  return {
    options,
    peer,
    get runtime() {
      return runtime;
    },
    restart,
    request,
    modelCalls: () => modelCalls,
    post(path: string, body: unknown, token?: string) {
      return request(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
      });
    },
    async receipt(token: string, value = event) {
      const response = await this.post(webhook, value, token);
      expect(response.status).toBe(200);
      const receipt = (await response.json()) as WebhookNoticeReceipt;
      expect(receipt.message_id).toMatch(/^msg_/);
      expect(receipt).toEqual({ message_id: receipt.message_id });
      return receipt;
    },
    async select(path: string) {
      const response = await request(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': path },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as ConversationSelection;
    },
  };
}

test('a configured webhook stores one quoted notice per source and event in its granted archived conversation', async () => {
  const app = setup(`[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
transport="websocket"
model="test"
voice="nuri"
responsesModel="test"`);
  const a = app.runtime.messages.ports.sessionId;
  const {
    snapshot: {
      session: { id: b },
    },
  } = await app.select('/v1/conversations?reuseEmpty=false');
  expect(b).not.toBe(a);
  const archived = await app.request(`/v1/conversations/${conversationId(a)}/organization`, {
    method: 'PATCH',
    body: JSON.stringify({ archived: true }),
  });
  expect(archived.status).toBe(200);
  const first = createToken(app.options, source);
  const second = createToken(app.options, source);
  for (const token of [first, second]) grantFixtureMessages(app.options, token, a);

  const manual = await app.post(
    '/v1/messages/notify',
    {
      sender: source,
      priority: 'silent',
      idempotency_key: event.event_id,
      text: 'Different, directly submitted notice.',
    },
    first,
  );
  expect(manual.status).toBe(200);
  const direct = (await manual.json()) as MessageView;
  const otherEvent = { ...event, text: 'A separate analysis is ready.' };
  const [left, retry, right] = await Promise.all([
    app.receipt(first),
    app.receipt(first),
    app.receipt(second, otherEvent),
  ]);
  expect(retry).toEqual(left);
  expect(new Set([left.message_id, right.message_id, direct.message.id]).size).toBe(3);
  app.restart();
  expect(app.runtime.messages.ports.sessionId).toBe(b);
  expect(await app.receipt(first, { text: event.text, event_id: event.event_id })).toEqual(left);
  expect(await app.receipt(second, otherEvent)).toEqual(right);
  expect((await app.post(webhook, { ...event, text: 'Changed' }, first)).status).toBe(409);
  expect(app.runtime.store.messages(a)).toHaveLength(3);
  expect(app.runtime.store.messages(b)).toEqual([]);
  expect(app.runtime.store.conversations.get(app.options.cwd, conversationId(a)).archived).toBe(
    true,
  );
  expect(app.peer.requests).toEqual([]);
  expect(app.modelCalls()).toBe(0);
  const detail = app.runtime.messages.get(left.message_id);
  const other = app.runtime.messages.get(right.message_id);
  expect(detail).toMatchObject({
    message: { state: 'queued', sessionId: a },
    details: {
      type: 'notify',
      standalone: true,
      priority: 'silent',
      sender: source,
      text: event.text,
    },
    attempts: [],
  });
  expect(detail.details.sourceRef).toMatch(/^source_/);
  expect(detail.details.sourceRef).toBe(direct.details.sourceRef);
  expect(other.details.sourceRef).toMatch(/^source_/);
  expect(other.details.sourceRef).not.toBe(detail.details.sourceRef);
  expect(other.details.sender).toBe(source);
  expect(detail.details.requestId).toBeUndefined();
  expect(detail.details.taskId).toBeUndefined();
  expect(app.runtime.store.snapshot(a).requests).toEqual([]);
  expect(app.runtime.store.snapshot(a).tasks).toEqual([]);

  const selection = await app.select(`/v1/conversations/${conversationId(a)}/resume`);
  const call = await client(app.runtime.url, cleanup, selection.audio.hello);
  expect(JSON.stringify(app.peer.requests)).toContain('conversation_updates');
  expect(JSON.stringify(app.peer.requests)).not.toContain(event.text);
  expect(app.runtime.store.deliveryAttempts(a, left.message_id)).toEqual([]);
  app.peer.receive({
    type: 'session.input_transcript.delta',
    delta: 'What did the report monitor say?',
  });
  const result = app.peer.result('notices');
  app.peer.call('notices', 'conversation_updates', { view: 'notices', id: null, offset: null });
  const wire = JSON.parse((await result).item.output) as { external: ExternalEnvelope };
  const { status, result: notices } = JSON.parse(wire.external.text) as {
    status: string;
    result: { items: { id: string }[] };
  };
  expect(status).toBe('succeeded');
  expect(notices.items).toHaveLength(3);
  const matches = notices.items.filter(({ id }) => id === left.message_id);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({
    source,
    sourceRef: detail.details.sourceRef,
    preview: event.text,
  });
  const quote = app.peer.result('notice-detail');
  app.peer.call('notice-detail', 'conversation_updates', {
    view: 'notices',
    id: left.message_id,
    offset: null,
  });
  const detailWire = JSON.parse((await quote).item.output) as { external: ExternalEnvelope };
  expect(outcome(detailWire.external)).toMatchObject({
    status: 'succeeded',
    result: { id: left.message_id, source, sourceRef: detail.details.sourceRef, text: event.text },
  });
  const recap = `${source} reported: ${event.text}`;
  app.peer.receive({ type: 'session.output_transcript.delta', delta: recap });
  call.ws.send(JSON.stringify({ type: 'finish' }));
  await call.closed;
  const history = await app.request(`/v1/conversations/${conversationId(a)}`);
  expect(history.status).toBe(200);
  const { conversation, entries } = (await history.json()) as ConversationView;
  expect(conversation.archived).toBe(true);
  expect(
    entries.filter((entry) => entry.role === 'assistant' && entry.text === recap),
  ).toHaveLength(1);
});

test('the webhook requires an explicit grant and cannot resurrect a deleted notice', async () => {
  const app = setup();
  const a = app.runtime.messages.ports.sessionId;
  const token = createToken(app.options, source);
  const id = listTokens(app.options)[0]!.id;
  expect((await app.post(webhook, event)).status).toBe(401);
  expect((await app.post(webhook, event, 'invalid')).status).toBe(401);
  expect((await app.post(webhook, event, token)).status).toBe(403);
  previousMessageRouting(app.options, token);
  expect((await app.post(webhook, event, token)).status).toBe(403);
  grantFixtureMessages(app.options, token, a);
  for (const wrong of [
    { text: event.text },
    { ...event, event_id: ' ' },
    { ...event, event_id: 'x'.repeat(201) },
    { ...event, text: ' ' },
    { ...event, text: { body: event.text } },
    { ...event, sender: 'Operations' },
    { ...event, conversation_id: conversationId(a) },
    { ...event, priority: 'now' },
    { ...event, shared_topic: 'reports' },
  ]) {
    expect((await app.post(webhook, wrong, token)).status).toBe(400);
  }
  expect(app.runtime.store.messages(a)).toEqual([]);

  const saved = await app.receipt(token);
  const next = { ...event, event_id: 'report-9' };
  setMessageAccess(app.options, `token:${id}`, null);
  expect((await app.post(webhook, next, token)).status).toBe(403);
  expect((await app.post(webhook, event, token)).status).toBe(403);
  expect(app.runtime.store.messages(a)).toHaveLength(1);

  grantFixtureMessages(app.options, token, a);
  expect(await app.receipt(token)).toEqual(saved);
  const {
    snapshot: {
      session: { id: b },
    },
  } = await app.select('/v1/conversations?reuseEmpty=false');
  grantFixtureMessages(app.options, token, b);
  expect((await app.post(webhook, event, token)).status).toBe(409);
  expect(app.runtime.store.messages(b)).toEqual([]);
  grantFixtureMessages(app.options, token, a);
  const removed = await app.request(`/v1/conversations/${conversationId(a)}`, {
    method: 'DELETE',
    headers: { 'Idempotency-Key': 'delete-original' },
  });
  expect(removed.status).toBe(200);
  expect((await app.post(webhook, next, token)).status).toBe(403);
  grantFixtureMessages(app.options, token, b);
  expect((await app.post(webhook, event, token)).status).toBe(409);
  expect(app.runtime.store.messages(b)).toEqual([]);
  revokeToken(app.options, id);
  expect((await app.post(webhook, next, token)).status).toBe(401);
  expect(app.runtime.store.messages(b)).toEqual([]);
});
