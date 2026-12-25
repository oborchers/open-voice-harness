import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { ConversationSelection, MessageView } from '@ovh/core/contracts';
import { createToken, listTokens, revokeToken } from '@ovh/server';
import { FakeLive } from '@ovh/live';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, launch, workspace } from './mcp-helpers';
import { rpc } from './mcp-helper';
import { client } from './live-tool-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const notice = { text: 'Meeting moved.', priority: 'now', sender: 'Calendar' };
const question = { question: 'Does Tuesday work?', sender: 'Calendar' };

function rest(base: string, operation: string, bearer: string | null, payload: object) {
  return fetch(base + 'v1/messages/' + operation, {
    method: 'POST',
    headers: {
      ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

test('an authenticated sender sends messages and questions without a per-sender right, keeps the exact answer and retry ownership, and never starts work', async () => {
  const options = workspace('[auth]\nmode="token"');
  const owner = createToken(options, 'Calendar');
  const principal = 'token:' + listTokens(options)[0]!.id;
  const other = createToken(options, 'Calendar', false);
  const runtime = launch(options);
  const target = runtime.messages.ports.sessionId;
  const notify = { ...notice, idempotency_key: 'notice' };
  const ask = { ...question, idempotency_key: 'question' };

  expect((await rest(runtime.url, 'notify', null, notify)).status).toBe(401);
  expect((await rest(runtime.url, 'ask', null, ask)).status).toBe(401);
  expect(runtime.messages.list()).toHaveLength(0);

  const first = await rest(runtime.url, 'notify', owner, notify);
  expect(first.status).toBe(200);
  const view = (await first.json()) as MessageView;
  expect(view).toMatchObject({
    message: { sessionId: target, state: 'queued' },
    details: { principal, sender: 'Calendar', standalone: true },
  });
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

  expect(await (await rest(runtime.url, 'notify', owner, notify)).json()).toMatchObject({
    message: { id: view.message.id },
  });
  const retry = await rest(runtime.url, 'ask', owner, ask);
  expect(await retry.json()).toMatchObject({
    message: { id: asked.message.id },
    details: { answer: { text: 'Tuesday' } },
  });
  expect(runtime.store.messages(target)).toHaveLength(3);
});

test('a named conversation keeps its message across selection, and another folder or a deleted conversation is refused', async () => {
  const options = workspace();
  const token = createToken(options, 'calendar');
  const runtime = launch(options);
  const target = runtime.messages.ports.sessionId;
  const id = conversationId(target);
  const changed = await fetch(runtime.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'select' },
  });
  expect(changed.status).toBe(200);
  const next = (await changed.json()) as ConversationSelection;
  expect(runtime.messages.ports.sessionId).not.toBe(target);

  const named = await rest(runtime.url, 'notify', token, {
    ...notice,
    conversation_id: id,
    idempotency_key: 'named',
  });
  expect(named.status).toBe(200);
  expect(await named.json()).toMatchObject({ message: { sessionId: target } });
  const selected = await rest(runtime.url, 'notify', token, {
    ...notice,
    idempotency_key: 'selected',
  });
  expect(await selected.json()).toMatchObject({
    message: { sessionId: runtime.messages.ports.sessionId },
  });
  expect(
    (await rest(runtime.url, 'notify', token, { ...notice, only_if_active: true })).status,
  ).toBe(409);
  expect(next.conversation.id).not.toBe(id);

  const folder = join(options.root, 'second');
  mkdirSync(folder);
  runtime.close();
  const elsewhere = launch({ ...options, cwd: folder });
  const active = await client(elsewhere.url, cleanup);
  expect(
    (await rest(elsewhere.url, 'notify', token, { ...notice, conversation_id: id })).status,
  ).not.toBe(200);
  expect(elsewhere.messages.list()).toHaveLength(0);
  expect(active.ws.readyState).toBe(WebSocket.OPEN);
  expect(elsewhere.store.session(elsewhere.messages.ports.sessionId).providerGen).toBe(1);
  active.ws.close();
  await active.closed;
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
    (await rest(returned.url, 'notify', token, { ...notice, conversation_id: id })).status,
  ).not.toBe(200);
});

for (const kind of ['notify', 'ask'] as const) {
  test(`opening another call and delivering an unrelated update leave standalone ${kind} for the caller to request`, async () => {
    const options = workspace();
    const bearer = createToken(options, 'Calendar');
    const original = launch(options);
    const id = original.messages.ports.sessionId;
    const input = {
      ...(kind === 'notify' ? notice : question),
      idempotency_key: 'received-while-away',
    };
    const accepted = await rest(original.url, kind, bearer, input);
    expect(accepted.status).toBe(200);
    const { message } = (await accepted.json()) as MessageView;
    original.close();
    const peer = new FakeLive();
    const runtime = startTestRuntime(options, { live: () => peer });
    cleanup.push(runtime.close);
    await client(runtime.url, cleanup);
    expect(runtime.store.attentionRecords(id)).toHaveLength(0);
    if (kind === 'ask') expect(runtime.inputs.list()).toHaveLength(1);

    runtime.messages.announcement('other-item', 'internal', 'Other update', {
      text: 'Other update',
    });
    runtime.attention.ready('pause');
    await Bun.sleep(850);
    expect(peer.received.map(({ text }) => text).join('')).toContain('Other update');
    runtime.attention.settle(runtime.store.pendingDelivery(id)[0]!.id, { outcome: 'ended' });
    await Bun.sleep(850);
    expect(peer.received).toHaveLength(1);
    expect(runtime.store.deliveryAttempts(id, message.id)).toHaveLength(0);

    const result = await runtime.tools.invoke('message_resume', {});
    expect(JSON.parse(result.text)).toMatchObject({ result: { scheduled: 1 } });
    await Bun.sleep(850);
    expect(peer.received[1]).toMatchObject({ kind, source: 'Calendar' });
    expect(runtime.store.deliveryAttempts(id, message.id)).toHaveLength(1);
    if (kind === 'ask') {
      expect(runtime.inputs.list()).toHaveLength(1);
      await runtime.messages.answer(message.id, 'Yes, Tuesday');
      expect(
        await (await rest(runtime.url, 'get', bearer, { message_id: message.id })).json(),
      ).toMatchObject({ details: { answer: { text: 'Yes, Tuesday' } } });
    }
  });
}

test('hanging up clears standalone offers even when an older audio client omits the new-start flag', async () => {
  const options = workspace();
  const bearer = createToken(options, 'Calendar');
  const peer = new FakeLive();
  const runtime = startTestRuntime(options, { live: () => peer });
  cleanup.push(runtime.close);
  const target = runtime.messages.ports.sessionId;
  const hello = { type: 'hello', version: 1, capabilities: ['rtc'] as ['rtc'] } as const;
  const addNotice = async (label: string) => {
    const response = await rest(runtime.url, 'notify', bearer, { ...notice, text: label });
    expect(response.status).toBe(200);
    return ((await response.json()) as MessageView).message.id;
  };
  // Notices that arrive before a call are offered only when the caller asks. A notice that
  // arrives during a call is announced by itself and needs no offer.
  const firstId = await addNotice('First message');
  const secondId = await addNotice('Second message');
  const firstCall = await client(runtime.url, cleanup, hello);
  const resumed = await runtime.tools.invoke('message_resume', {});
  expect(JSON.parse(resumed.text)).toMatchObject({ result: { scheduled: 2 } });
  await Bun.sleep(850);
  expect(peer.received).toHaveLength(1);
  firstCall.ws.send(JSON.stringify({ type: 'finish' }));
  await firstCall.closed;

  await client(runtime.url, cleanup, hello);
  runtime.attention.ready('pause');
  await Bun.sleep(850);
  expect(runtime.store.deliveryAttempts(target, secondId)).toHaveLength(0);
  expect(peer.received).toHaveLength(1);
  const requested = await runtime.tools.invoke('message_resume', {});
  // A client without the flag still starts a new call. The first message was handed off but
  // never accepted, so the new call may offer it again. The second waits behind it.
  expect(JSON.parse(requested.text)).toMatchObject({ result: { scheduled: 2 } });
  await Bun.sleep(850);
  expect(runtime.store.deliveryAttempts(target, firstId)).toHaveLength(2);
  expect(runtime.store.deliveryAttempts(target, secondId)).toHaveLength(0);
});

test('a revoked token is rejected at once and a configured token works again when re-enabled', async () => {
  const options = workspace('[auth]\nmode="token"\ntoken_env="OVH_TEST_SENDER_ENV"');
  const secret = 'fixture-configured-sender-000000000001';
  const issued = createToken(options, 'Calendar');
  process.env['OVH_TEST_SENDER_ENV'] = secret;
  cleanup.push(() => {
    delete process.env['OVH_TEST_SENDER_ENV'];
  });
  let runtime = launch(options);
  const send = (bearer: string, key: string) =>
    rest(runtime.url, 'notify', bearer, { ...notice, idempotency_key: key });
  expect((await send(issued, 'issued-1')).status).toBe(200);
  expect((await send(secret, 'configured-1')).status).toBe(200);

  revokeToken(options, listTokens(options).find(({ sender }) => sender === 'Calendar')!.id);
  expect((await send(issued, 'issued-2')).status).toBe(401);

  // Disable the configured token by removing it from the configuration.
  runtime.close();
  const configPath = join(options.home, 'config.toml');
  const enabled = readFileSync(configPath, 'utf8');
  writeFileSync(configPath, enabled.replace(/token_env\s*=\s*"[^"]*"\n?/, ''));
  runtime = launch(options);
  expect((await send(secret, 'configured-2')).status).toBe(401);
  runtime.close();
  writeFileSync(configPath, enabled);
  runtime = launch(options);
  expect((await send(secret, 'configured-3')).status).toBe(200);
});
