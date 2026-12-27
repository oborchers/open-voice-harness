import { expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import { parseId, type ContentRef } from '@ovh/core/contracts';
import { status, type StatusPorts } from '../../packages/agents/src/status';
import { trace } from '@ovh/server';
import type { Trace } from '../../packages/server/src/ingress/trace';
import { traceWorld } from './trace-fixture';

type World = ReturnType<typeof traceWorld>;
const options = (w: World) => ({ home: w.home, cwd: w.root });
const read = (w: World, id: string) => JSON.parse(trace(options(w), { id, json: true })) as Trace;
const words = (result: Trace) =>
  result.stages
    .filter(({ key }) => key.startsWith('fetched') || key === 'asked')
    .map(({ status, label }) => `${status}: ${label}`);

/** A remote result that arrived after hangup, which a later call then reads. */
async function lateResult(w: World) {
  await w.call();
  const { id } = await w.request('later');
  w.hangUp();
  await w.complete(id);
  await w.call('second');
  w.store.voice.endCall(w.sessionId);
  return id;
}

test.each(['gpt-live', 'gemini-live'] as const)(
  'an overview without an ID names what %s got, and how far it came',
  async (provider) => {
    const w = traceWorld(provider);
    try {
      const id = await lateResult(w);
      const reader = await w.request('answer', 'conversation_updates', { view: 'history' });
      w.deliver(reader.id, provider === 'gemini-live' ? 'offered' : 'sent');
      w.acknowledge([reader.id]);
      const fetched = read(w, id).stages.find(({ key }) => key === 'fetched');
      expect(fetched).toMatchObject({
        status: 'confirmed',
        label: 'returned by a conversation_updates call',
      });
      expect(fetched!.detail).toContain(`${reader.id}, conversation_updates, version `);
      expect(words(read(w, id)).at(-1)).toBe(
        provider === 'gemini-live'
          ? 'not observable: result of that call accepted by the model'
          : 'confirmed: result of that call accepted by the model',
      );
      expect(trace(options(w), { id })).not.toContain('CANARY');
    } finally {
      w.close();
    }
  },
);

test('what the user read in the app is no handover to a model', async () => {
  const w = traceWorld();
  try {
    const id = await lateResult(w);
    w.store.inbox.read.seen(w.sessionId, [{ id, revision: Number.MAX_SAFE_INTEGER }]);
    const result = read(w, id);
    expect(words(result)).toEqual([]);
    expect(result.notes.join(' ')).toContain('Marked read in the inbox.');
  } finally {
    w.close();
  }
});

test('a failed read of one question proves the attempt and nothing more', async () => {
  const w = traceWorld();
  try {
    const id = await lateResult(w);
    await w.request('answer', 'conversation_updates', { view: 'questions', id });
    expect(words(read(w, id))).toEqual([
      'confirmed: named by a later conversation_updates call',
      'failed: what it returned reached the model',
    ]);
  } finally {
    w.close();
  }
});

test('a failed record of a read changes nothing about the call', async () => {
  const w = traceWorld();
  try {
    const id = await lateResult(w);
    const record = w.store.recordEvent.bind(w.store);
    w.store.recordEvent = (session, type, data) => {
      if (type === 'content.fetched') throw new Error('disk full');
      record(session, type, data);
    };
    const reader = await w.request('answer', 'conversation_updates', { view: 'history' });
    expect(await reader.result).toBeDefined();
    expect(w.store.record(reader.id)?.state).toBe('succeeded');
    expect(words(read(w, id))).toEqual([]);
  } finally {
    w.close();
  }
});

test('a read from another conversation says so', async () => {
  const w = traceWorld();
  try {
    const id = await lateResult(w);
    const other = w.store.create(w.root).id;
    w.store.recordEvent(other, 'content.fetched', {
      callId: 'call_00000000000000000000009999',
      items: [{ id, revision: 1, path: 'inbox_tool' }],
    });
    const fetched = read(w, id).stages.find(({ key }) => key === 'fetched');
    expect(fetched!.detail).toContain('in another conversation');
    expect(read(w, id).conversationId).toBe(conversationId(w.sessionId));
  } finally {
    w.close();
  }
});

test('a typed read shows how the typed reply ended, and a background read no delivery', async () => {
  const w = traceWorld();
  try {
    const id = await lateResult(w);
    const typed = await w.typed('running');
    const items = [{ id, revision: 1, path: 'mcp_result' }];
    const fetched = (callId: string) =>
      w.store.recordEvent(w.sessionId, 'content.fetched', { callId, items });
    fetched(typed.call);
    expect(words(read(w, id))).toEqual([
      'confirmed: returned by a notes__ask call',
      'open: text reply after that read completed',
    ]);
    w.store.recordEvent(w.sessionId, 'conversation.reply_failed', {
      id: typed.id,
      errorClass: 'exception',
      step: 'model',
    });
    w.store.typed.put(w.sessionId, { ...w.store.typed.get(typed.id)!, state: 'failed' });
    const failed = read(w, id).stages.find(({ key }) => key === 'fetchedReply');
    expect(failed!.detail).toContain('exception in the model step');
    // The typed call's own trace names the same cause.
    expect(read(w, typed.call).stages.find(({ key }) => key === 'reply')!.detail).toContain(
      'exception in the model step',
    );
    const background = w.id('call');
    w.store.putRecord({
      id: background,
      sessionId: w.sessionId,
      state: 'succeeded',
      data: { scope: 'builtin', providerCallId: 'b', providerGen: 0, name: 'status', input: {} },
    });
    fetched(background);
    const result = read(w, id);
    expect(words(result)).toEqual(['confirmed: returned by a status call']);
    expect(result.stages.find(({ key }) => key === 'fetched')!.detail).toContain('2 reads');
    // A record of a read whose call is gone still says that it was returned.
    fetched('call_00000000000000000000009998');
    expect(words(read(w, id))).toEqual(['confirmed: returned by a later call']);
  } finally {
    w.close();
  }
});

test('the open questions that a task read hands over are named', async () => {
  const task = parseId('task', 'task_00000000000000000000000001');
  const request = { requestId: 'req_00000000000000000000000002', taskId: task, options: [] };
  const ports = {
    agents: {
      status: () => Promise.resolve({ taskId: task, state: 'waiting_input', output: '' }),
      canSteer: () => false,
    },
    pending: () => [request],
  } as unknown as StatusPorts;
  const named: [string, readonly ContentRef[]][] = [];
  await status(
    ports,
    { id: task },
    {
      fetched: (path, items) => named.push([path, items]),
    },
  );
  expect(named).toEqual([['task_request', [{ id: request.requestId, revision: 0 }]]]);
});
