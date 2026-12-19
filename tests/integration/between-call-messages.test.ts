import { afterEach, expect, test } from 'bun:test';
import { conversationId, externalEnvelope } from '@ovh/core';
import type { ConversationSelection, MessageView } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { createToken, listTokens, setMessageAccess } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';
import { client } from './live-tool-helper';
import { previousMessageRouting } from '../fixtures/message-access';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

async function until(read: () => boolean) {
  const end = Date.now() + 2500;
  while (!read()) {
    if (Date.now() > end) throw new Error('Timed out waiting for message delivery');
    await Bun.sleep(10);
  }
}

function fixture(recovery = '', standalone = true) {
  const options = workspace(`${recovery}[profile.live]\nadapter="fake"`);
  const bearer = createToken(options, 'Calendar');
  if (!standalone) previousMessageRouting(options, bearer);
  const peers: FakeLive[] = [];
  const runtime = startTestRuntime(options, {
    live: () => {
      const peer = new FakeLive();
      peers.push(peer);
      return peer;
    },
  });
  cleanup.push(() => runtime.close());
  const session = runtime.messages.ports.sessionId;
  const target = conversationId(session);
  const principal = 'token:' + listTokens(options)[0]!.id;
  if (standalone) setMessageAccess(options, principal, target);
  async function send(kind: 'notify' | 'ask', key: string, extra: object = {}) {
    const response = await fetch(new URL(`v1/messages/${kind}`, runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({
        sender: 'Calendar',
        idempotency_key: key,
        ...(kind === 'notify' ? { text: key, priority: 'pause' } : { question: 'Same question?' }),
        ...extra,
      }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as MessageView;
  }
  async function finish(call: Awaited<ReturnType<typeof client>>) {
    call.ws.send(JSON.stringify({ type: 'finish' }));
    await call.closed;
  }
  async function setting(enabled: boolean) {
    const response = await fetch(new URL('v1/settings/live', runtime.url), {
      method: 'PUT',
      headers: { Origin: new URL(runtime.url).origin },
      body: JSON.stringify({
        adapters: { fake: { configVersion: 1, values: { betweenCallMessagesSpoken: enabled } } },
      }),
    });
    expect(response.status).toBe(200);
  }
  const received = () =>
    peers.flatMap((peer) => peer.received).filter(({ kind }) => ['notify', 'ask'].includes(kind));
  async function delivered(view: MessageView) {
    await until(() => received().some(({ text }) => text.includes(view.message.id)));
    const attempt = runtime.store.pendingDelivery(session)[0]!;
    expect(attempt.data.messageId).toBe(view.message.id);
    runtime.attention.settle(attempt.id, { outcome: 'accepted' });
    runtime.attention.settle(attempt.id, { outcome: 'uncertain' });
  }
  return { runtime, session, target, principal, send, finish, setting, received, delivered };
}

test('between-call notices and exact questions wait for their own conversation without starting voice', async () => {
  const f = fixture();
  await f.finish(await client(f.runtime.url, cleanup));
  const notify = await f.send('notify', 'Ready for the next call');
  const first = await f.send('ask', 'first-question');
  const second = await f.send('ask', 'second-question');
  expect(f.runtime.store.voice.since(f.session)).toBeUndefined();
  expect(f.runtime.store.voice.callGeneration(f.session)).toBe(1);
  expect(f.runtime.store.session(f.session).providerGen).toBe(1);
  expect(f.received()).toHaveLength(0);
  expect(f.runtime.store.snapshot(f.session).tasks).toHaveLength(0);
  expect((await f.send('notify', 'Ready for the next call')).message.id).toBe(notify.message.id);
  expect((await f.send('ask', 'first-question')).message.id).toBe(first.message.id);

  const created = await fetch(new URL('v1/conversations', f.runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': 'other-conversation' },
  });
  expect(created.status).toBe(200);
  const other = (await created.json()) as ConversationSelection;
  await f.finish(await client(f.runtime.url, cleanup));
  expect(f.runtime.store.messages(other.snapshot.session.id)).toHaveLength(0);
  expect(f.received()).toHaveLength(0);
  const selected = await fetch(new URL(`v1/conversations/${f.target}/resume`, f.runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': 'return' },
  });
  expect(selected.status).toBe(200);
  const call = await client(f.runtime.url, cleanup);
  await f.delivered(notify);
  await f.delivered(first);
  await f.delivered(second);
  await f.runtime.messages.answerHere(second.message.id, 'Use Tuesday');
  expect(f.runtime.messages.get(second.message.id).details.answer?.text).toBe('Use Tuesday');
  expect(f.runtime.messages.get(first.message.id).details.answer).toBeUndefined();
  expect((await f.send('notify', 'Ready for the next call')).message.id).toBe(notify.message.id);
  expect((await f.send('ask', 'first-question')).message.id).toBe(first.message.id);
  f.runtime.attention.ready('pause');
  await f.finish(call);
  await f.finish(await client(f.runtime.url, cleanup));
  expect(f.received()).toHaveLength(3);
  expect(f.runtime.store.deliveryAttempts(f.session, notify.message.id)).toHaveLength(1);
});

for (const enabled of [false, true]) {
  test(`next call reads the current setting, enabled=${enabled}, and excludes stale notices and internal results`, async () => {
    const f = fixture();
    await f.setting(!enabled);
    await f.finish(await client(f.runtime.url, cleanup));
    const current = await f.send('notify', 'current', { key: 'status' });
    const expired = await f.send('notify', 'expired', { expires_in: 1 });
    const old = await f.send('notify', 'old', { key: 'replace' });
    const replacement = await f.send('notify', 'replacement', { key: 'replace' });
    const withdrawn = await f.send('notify', 'withdrawn');
    f.runtime.messages.cancel(withdrawn.message.id, f.principal);
    const internal = externalEnvelope(f.runtime.store, f.session, {
      id: 'call_internal',
      source: 'tool',
      kind: 'result',
      text: 'Internal result',
      time: new Date().toISOString(),
    });
    f.runtime.messages.toolResult('tool', internal);
    await until(() => Date.now() >= Date.parse(expired.details.expiresAt!));
    await f.setting(enabled);
    const call = await client(f.runtime.url, cleanup);
    if (enabled) {
      await f.delivered(current);
      await f.delivered(replacement);
    } else {
      await Bun.sleep(850);
      expect(f.received()).toHaveLength(0);
      expect(f.runtime.messages.get(current.message.id).message.state).toBe('queued');
      const resumed = await f.runtime.tools.invoke('message_resume', {});
      expect(JSON.parse(resumed.text)).toMatchObject({ result: { scheduled: 2 } });
      await f.delivered(current);
      await f.delivered(replacement);
    }
    for (const view of [expired, old, withdrawn])
      expect(f.runtime.store.deliveryAttempts(f.session, view.message.id)).toHaveLength(0);
    expect(f.received().some(({ text }) => text.includes('Internal result'))).toBe(false);
    await f.finish(call);
  });
}

for (const kind of ['notify', 'ask'] as const) {
  for (const expiredGrace of [false, true]) {
    test(`a ${kind} after connection loss reaches the next fresh call once, recovery expired=${expiredGrace}`, async () => {
      const f = fixture(expiredGrace ? '[profile.recovery]\ngraceSeconds=0.05\n' : '');
      const lost = await client(f.runtime.url, cleanup);
      lost.ws.close();
      await lost.closed;
      await until(
        () =>
          f.runtime.store.session(f.session).state === (expiredGrace ? 'detached' : 'client_away'),
      );
      const view = await f.send(kind, 'after-network-loss');
      expect(view.details).toMatchObject({ deliveryCallGen: 1, nextCallGen: 2 });
      expect(f.runtime.store.voice.callGeneration(f.session)).toBe(1);
      const next = await client(f.runtime.url, cleanup);
      expect(next.welcome?.resumed).toBe(false);
      await f.delivered(view);
      await f.finish(next);
      await f.finish(await client(f.runtime.url, cleanup));
      expect(f.received()).toHaveLength(1);
      expect(f.runtime.store.deliveryAttempts(f.session, view.message.id)).toHaveLength(1);
    });
  }
}

test('resuming the same call does not repeat between-call notices or questions', async () => {
  const f = fixture();
  await f.finish(await client(f.runtime.url, cleanup));
  const notify = await f.send('notify', 'before-resumable-call');
  const ask = await f.send('ask', 'before-resumable-call');
  const call = await client(f.runtime.url, cleanup);
  await f.delivered(notify);
  await f.delivered(ask);
  const generation = f.runtime.store.voice.deliveryGeneration(f.session);
  call.ws.close();
  await call.closed;
  await until(() => f.runtime.store.session(f.session).state === 'client_away');
  const resumed = await client(f.runtime.url, cleanup, {
    type: 'hello',
    version: 1,
    resumeToken: call.welcome!.resumeToken!,
  });
  expect(resumed.welcome?.resumed).toBe(true);
  expect(f.runtime.store.voice.deliveryGeneration(f.session)).toBe(generation);
  await Bun.sleep(850);
  expect(f.received()).toHaveLength(2);
  for (const view of [notify, ask])
    expect(f.runtime.store.deliveryAttempts(f.session, view.message.id)).toHaveLength(1);
  await f.finish(resumed);
});

for (const standalone of [false, true]) {
  for (const enabled of standalone ? [true] : [false, true]) {
    for (const kind of ['notify', 'ask'] as const) {
      test(`${kind} received during a short network loss reaches the resumed call, standalone=${standalone}, enabled=${enabled}`, async () => {
        const f = fixture('', standalone);
        await f.setting(enabled);
        const call = await client(f.runtime.url, cleanup);
        call.ws.close();
        await call.closed;
        await until(() => f.runtime.store.session(f.session).state === 'client_away');
        const view = await f.send(kind, 'during-short-network-loss');
        expect(view.details).toMatchObject({ deliveryCallGen: 1, nextCallGen: 2 });
        expect(view.details.standalone).toBe(standalone ? true : undefined);
        expect(f.received()).toHaveLength(0);
        const resumed = await client(f.runtime.url, cleanup, {
          type: 'hello',
          version: 1,
          resumeToken: call.welcome!.resumeToken!,
        });
        expect(resumed.welcome?.resumed).toBe(true);
        expect(f.runtime.store.voice.deliveryGeneration(f.session)).toBe(1);
        await f.delivered(view);
        expect(f.runtime.store.deliveryAttempts(f.session, view.message.id)).toHaveLength(1);
        await f.finish(resumed);
      });
    }
  }
}
