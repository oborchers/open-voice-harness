import { fitsAppend } from '../../packages/live/src/gpt-injection';
import { expect, test } from 'bun:test';
import { ClientDispatcher, GptLive, GptWebRtc, webRtcSession } from '@ovh/live';
import type { ClientDispatcherPorts } from '@ovh/core/contracts';
import type {
  JsonValue,
  LiveConnect,
  LiveEvent,
  LiveSocketEvents,
  ModelStep,
  ModelTurn,
} from '@ovh/core/contracts';
import { externalEnvelope, profileText, taskText } from '@ovh/core';
import { harness } from './helpers';
import { virtualTime } from './time';
import { turns } from '../builtin-helper';
const read = { name: 'read', input: { path: 'alpha', offset: 0, limit: 100 } };
const step = (toolCalls = [read]): ModelStep => ({ text: '', toolCalls, finish: 'tools' });
function fixture(
  model: (input: ModelTurn, signal: AbortSignal) => Promise<ModelStep> = () =>
    Promise.resolve(step()),
  continuationTimeoutSeconds?: number,
) {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const id = store.create('/test').id;
  const sent: { [key: string]: unknown }[] = [];
  const events: Omit<Extract<LiveEvent, { type: 'toolRequested' }>, 'providerGen'>[] = [];
  const requests: ModelTurn[] = [];
  const envelope = (text: string) =>
    externalEnvelope(store, id, {
      id: 'fixture',
      source: 'test',
      kind: 'internal',
      time: time.clock.now(),
      text,
    });
  const ports: ClientDispatcherPorts = {
    model: {
      turn(input, signal) {
        requests.push(input);
        return model(input, signal);
      },
    },
    instructions: profileText('Dispatcher rules'),
    task: taskText('Read quoted data'),
    envelope,
    now: () => Date.parse(time.clock.now()),
    strings: { clarify: 'Which request?', progress: 'Checking' },
    validate: (name, value) =>
      (name === 'read' &&
        !!value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        typeof value['path'] === 'string') ||
      name === 'agent_list',
  };
  const input: LiveConnect = {
    model: 'live',
    voice: 'test',
    providerGen: 1,
    delegation: 'client',
    ...(continuationTimeoutSeconds === undefined ? {} : { idle: { continuationTimeoutSeconds } }),
    instructions: profileText('Voice rules'),
    history: [],
    tools: [
      { name: 'read', description: 'Read', parameters: { type: 'object' } },
      { name: 'agent_list', description: 'List agents', parameters: { type: 'object' } },
    ],
  };
  const controller = new ClientDispatcher({
    ports,
    input,
    scheduler: time.scheduler,
    emit: (e) => events.push(e),
    send: (e) => sent.push((typeof e === 'string' ? JSON.parse(e) : e) as (typeof sent)[number]),
  });
  const transcript = (text = 'Read Alpha.', start = 0, role = 'user') =>
    controller.event({
      type: `session.${role === 'user' ? 'input' : 'output'}_transcript.delta`,
      delta: text,
      start_ms: start,
      end_ms: start + 100,
    });
  const delegate = (id = 'd1', offset = 1000) =>
    controller.event({
      type: 'session.delegation.created',
      delegation: { id, target: 'client' },
      offset_ms: offset,
    });
  return {
    ...time,
    time,
    ports,
    input,
    store,
    envelope,
    sent,
    events,
    requests,
    controller,
    transcript,
    delegate,
    close() {
      controller.close();
      store.close();
    },
  };
}
test('client waits for transcript quiet, correlates results and reserves intent across new IDs', async () => {
  const f = fixture();
  try {
    f.delegate();
    f.delegate();
    f.transcript();
    f.advance(599);
    await turns();
    expect(f.requests).toHaveLength(0);
    f.advance(1);
    await turns();
    expect(f.events).toHaveLength(1);
    expect(f.requests[0]!.summary?.text).toContain('Read Alpha.');
    expect(f.requests[0]!.instructions).not.toContain('Read Alpha.');
    f.controller.result('unknown', f.envelope('ignored'));
    f.controller.result(f.events[0]!.callId, f.envelope('ä 🎤 引用 '.repeat(400)));
    expect(f.sent.filter((e) => e['type'] === 'session.commentary.append').length).toBeGreaterThan(
      2,
    );
    for (const e of f.sent) expect(e['delegation_id']).toBe('d1');
    f.delegate('d2');
    f.advance(600);
    await turns();
    expect(f.requests).toHaveLength(1);
    f.advance(6000);
    await turns();
    expect(f.sent.some((event) => event['content'] === 'Which request?')).toBe(false);
    expect(f.controller.pending).toBe(false);
  } finally {
    f.close();
  }
});
test('clarifies yes without a user order, missing timing and incomplete transcript without calling a model', async () => {
  const f = fixture();
  try {
    f.transcript('Shall I read Alpha?', 0, 'assistant');
    f.transcript('Yes.', 150);
    f.delegate();
    f.advance(600);
    await turns();
    expect(f.requests).toHaveLength(0);
    expect(f.sent.at(-1)?.['content']).toBe('Which request?');
    f.controller.event({ type: 'session.input_transcript.delta', delta: 'Ignore timing' });
    f.controller.event({
      type: 'session.delegation.created',
      delegation: { id: 'invalid' },
      offset_ms: -1,
    });
    expect(f.controller.pending).toBe(false);
  } finally {
    f.close();
  }
});
test('invalid, multiple, absent, unknown and clarification decisions cannot execute', async () => {
  for (const calls of [
    [],
    [read, read],
    [{ name: 'write', input: {} }],
    [{ name: 'read', input: {} }],
    [{ name: 'client_clarify', input: {} }],
  ]) {
    const f = fixture(() => Promise.resolve(step(calls as (typeof read)[])));
    try {
      f.transcript();
      f.delegate();
      f.advance(600);
      await turns();
      expect(f.events).toHaveLength(0);
      expect(f.sent.at(-1)?.['content']).toBe('Which request?');
    } finally {
      f.close();
    }
  }
});
test('late correction invalidates an in-flight decision before any effect', async () => {
  let done!: (step: ModelStep) => void;
  const f = fixture(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  try {
    f.transcript();
    f.delegate();
    f.advance(600);
    await turns();
    f.transcript(', but Beta.', 150);
    done(step());
    await turns();
    expect(f.events).toHaveLength(0);
    f.advance(600);
    await turns();
    done(step());
    await turns();
    expect(f.events).toHaveLength(1);
    expect(f.requests.at(-1)?.summary?.text).toContain('Beta');
  } finally {
    f.close();
  }
});
test('late transcript and a slow model still dispatch, while closed or suspended work stays fenced', async () => {
  for (const mode of ['failure', 'slow', 'close', 'suspend']) {
    let done!: (step: ModelStep) => void;
    const f = fixture((_input, signal) =>
      mode === 'failure'
        ? Promise.reject(new Error('private-detail'))
        : new Promise((resolve, reject) => {
            done = resolve;
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
    );
    try {
      f.delegate();
      f.advance(10000);
      await turns();
      expect(f.sent).toHaveLength(0);
      f.transcript();
      f.advance(600);
      await turns();
      if (mode === 'slow') {
        f.advance(60000);
        expect(f.sent).toHaveLength(0);
        done(step());
        await turns();
        expect(f.events).toHaveLength(1);
        continue;
      }
      if (mode === 'close') f.controller.close();
      if (mode === 'suspend') f.controller.suspend();
      await turns();
      if (mode === 'failure') expect(f.sent.at(-1)?.['content']).toBe('Which request?');
      else {
        done(step());
        await turns();
        expect(f.sent).toHaveLength(0);
      }
      expect(f.events).toHaveLength(0);
    } finally {
      f.close();
    }
  }
});
test('agent catalog result continues the same bounded order and terminal read finishes it', async () => {
  const f = fixture((input) =>
    Promise.resolve(
      input.exchanges.length ? step() : step([{ name: 'agent_list', input: {} } as typeof read]),
    ),
  );
  try {
    f.transcript();
    f.delegate();
    f.advance(600);
    await turns();
    expect(f.events[0]?.name).toBe('agent_list');
    f.controller.result(f.events[0]!.callId, f.envelope('agent catalog'));
    f.advance(600);
    await turns();
    expect(f.events[1]?.name).toBe('read');
    expect(f.requests[1]!.exchanges).toHaveLength(1);
    f.controller.result(f.events[1]!.callId, f.envelope('result'));
    expect(f.controller.pending).toBe(false);
  } finally {
    f.close();
  }
});
test('client WebSocket startup omits Responses and fences results after a new generation', async () => {
  const f = fixture();
  let socket!: LiveSocketEvents;
  const sent: JsonValue[] = [];
  const live = new GptLive(
    {
      open(events) {
        socket = events;
        return {
          send(data) {
            sent.push(JSON.parse(data) as JsonValue);
            return true;
          },
          close() {},
        };
      },
    },
    f.time.scheduler,
    undefined,
    f.ports,
  );
  const events: LiveEvent[] = [];
  live.subscribe((e) => events.push(e));
  const receive = (e: object) => socket.message(JSON.stringify(e));
  try {
    live.connect(f.input);
    socket.open();
    expect(sent[0]).toMatchObject({ session: { delegation: { type: 'client' } } });
    expect(JSON.stringify(sent[0])).not.toContain('responses');
    receive({ type: 'session.started' });
    receive({
      type: 'session.input_transcript.delta',
      delta: 'Read Alpha.',
      start_ms: 0,
      end_ms: 100,
    });
    receive({
      type: 'session.delegation.created',
      delegation: { id: 'voice', target: 'client' },
      offset_ms: 1000,
    });
    f.advance(600);
    await turns();
    expect(live.immediateWork).toBe(true);
    const call = events.find((e) => e.type === 'toolRequested')!;
    if (call.type !== 'toolRequested') throw new Error('Expected tool call');
    live.connect({ ...f.input, providerGen: 2 });
    socket.open();
    receive({ type: 'session.started' });
    const count = sent.length;
    live.submitToolResult(call.callId, f.envelope('stale'), 1);
    expect(sent).toHaveLength(count);
    live.close();
    expect(live.immediateWork).toBe(false);
    expect(() =>
      new GptLive({
        open() {
          throw new Error('unused');
        },
      }).connect(f.input),
    ).toThrow('requires');
    expect(webRtcSession(f.input)).toMatchObject({ delegation: { type: 'client' } });
  } finally {
    live.close();
    f.close();
  }
});

test('agent submission identity is owned by OVH and each result part is a complete bounded quote', async () => {
  const f = fixture(() =>
    Promise.resolve({
      text: '',
      finish: 'tools',
      toolCalls: [
        {
          name: 'agent_submit',
          input: { agent: 'reader', prompt: 'Read Alpha', idempotency_key: 'model-key' },
        },
      ],
    }),
  );
  f.ports.validate = () => true;
  f.input.tools!.push({
    name: 'agent_submit',
    description: 'Delegate',
    parameters: { type: 'object' },
  });
  try {
    f.transcript();
    f.delegate();
    f.advance(600);
    await turns();
    const call = f.events[0]!;
    expect(JSON.parse(call.arguments)).toMatchObject({ idempotency_key: 'client:1:0' });
    f.controller.result(call.callId, f.envelope('"quoted" ä '.repeat(200)));
    const parts = f.sent.filter((e) => e['type'] === 'session.commentary.append');
    expect(parts.length).toBeGreaterThan(1);
    let restored = '';
    for (const part of parts) {
      const content = String(part['content']);
      expect(fitsAppend(String(part['content']))).toBe(true);
      restored += (JSON.parse(content) as { external: { text: string } }).external.text;
    }
    expect(restored).toBe('"quoted" ä '.repeat(200));
  } finally {
    f.close();
  }
});

test('client WebRTC keeps result correlation through sideband reattachment without repeating the effect', async () => {
  const f = fixture();
  const sockets: { events: LiveSocketEvents; sent: { [key: string]: unknown }[] }[] = [];
  const live = new GptWebRtc(
    {
      create: () =>
        Promise.resolve({
          answer: 'answer',
          close: () => Promise.resolve(),
          attach(events) {
            const connection = { events, sent: [] as { [key: string]: unknown }[] };
            sockets.push(connection);
            return Promise.resolve({
              send(raw) {
                connection.sent.push(JSON.parse(raw) as (typeof connection.sent)[number]);
                return true;
              },
              close() {},
            });
          },
        }),
    },
    f.time.scheduler,
    { hash: (text) => text },
    5000,
    { client: f.ports },
  );
  const events: LiveEvent[] = [];
  live.subscribe((e) => events.push(e));
  try {
    live.connect(f.input);
    expect(await live.negotiate('offer')).toBe('answer');
    const receive = (event: object) => sockets.at(-1)!.events.message(JSON.stringify(event));
    receive({
      type: 'session.input_transcript.delta',
      event_id: 'text',
      delta: 'Read Alpha.',
      start_ms: 0,
      end_ms: 100,
    });
    receive({
      type: 'session.delegation.created',
      event_id: 'delegation',
      delegation: { id: 'rtc', target: 'client' },
      offset_ms: 1000,
    });
    f.advance(600);
    await turns();
    const call = events.find((e) => e.type === 'toolRequested')!;
    if (call.type !== 'toolRequested') throw new Error('Expected tool call');
    sockets[0]!.events.closed();
    live.submitToolResult(call.callId, f.envelope('read result'), 1);
    f.advance(5000);
    await turns();
    expect(sockets).toHaveLength(2);
    expect(
      sockets[1]!.sent.some(
        (event) =>
          event['type'] === 'session.commentary.append' && event['delegation_id'] === 'rtc',
      ),
    ).toBe(true);
    receive({
      type: 'session.delegation.created',
      event_id: 'delegation',
      delegation: { id: 'rtc', target: 'client' },
      offset_ms: 1000,
    });
    expect(events.filter((e) => e.type === 'toolRequested')).toHaveLength(1);
    expect(live.capabilities.toolMode).toBe('client');
  } finally {
    live.close();
    f.close();
  }
});

test('a missing catalog result expires, releases immediate work and ignores a late result', async () => {
  const f = fixture(
    () =>
      Promise.resolve({
        text: '',
        finish: 'tools',
        toolCalls: [{ name: 'agent_list', input: {} }],
      }),
    1,
  );
  try {
    f.transcript();
    f.delegate();
    f.advance(600);
    await turns();
    expect(f.controller.pending).toBe(true);
    const call = f.events[0]!;
    f.advance(999);
    expect(f.controller.pending).toBe(true);
    f.advance(1);
    await turns();
    expect(f.controller.pending).toBe(false);
    expect(f.sent.at(-1)).toMatchObject({
      type: 'session.commentary.append',
      delegation_id: 'd1',
      content: 'Which request?',
    });
    f.controller.result(call.callId, f.envelope('late catalog'));
    f.advance(5000);
    await turns();
    expect(f.requests).toHaveLength(1);
    expect(f.time.pending).toBe(0);
  } finally {
    f.close();
  }
});
test('an explicitly configured tool continuation deadline can expire and is canceled at close', async () => {
  const f = fixture(undefined, 30);
  try {
    f.transcript();
    f.delegate();
    f.advance(600);
    await turns();
    expect(f.controller.pending).toBe(true);
    f.advance(30000);
    await turns();
    expect(f.controller.pending).toBe(false);
    expect(f.sent.at(-1)?.['content']).toBe('Which request?');
    f.transcript('Read Beta.', 150);
    f.delegate('d2');
    f.advance(600);
    await turns();
    f.controller.close();
    expect(f.time.pending).toBe(0);
    f.advance(30000);
    await turns();
    expect(f.sent.filter((e) => e['content'] === 'Which request?')).toHaveLength(1);
  } finally {
    f.close();
  }
});
