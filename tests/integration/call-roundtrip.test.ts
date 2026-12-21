import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { clock } from '../../packages/server/src/platform/runtime';
import { virtualTime } from '../unit/time';
import { client, geminiPeer } from './live-tool-helper';
import { acknowledgement, answer, taskServer } from './mcp-task-peer';
import { cleanup, put, workspace } from './mcp-helpers';
import { profile, roundtrip, type Frame, type Roundtrip } from './roundtrip-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const review = 'Review passed.';
const starts = (f: Roundtrip) => f.sent('session.start').length;
const toolCalls = (f: Roundtrip) =>
  f.server.requests.filter(({ method }) => method === 'tools/call');
const envelope = (frame: Frame) =>
  (
    JSON.parse(frame.content!) as {
      external: { id: string; kind: string; source: string; text: string };
    }
  ).external;
/** The message ID inside the announcement of a reply. */
const messageOf = (frame: Frame) =>
  (JSON.parse(envelope(frame).text) as { messageId: string }).messageId;
const history = (f: Roundtrip) =>
  f.runtime.store.conversations
    .history(f.id)
    .filter(({ toolEvent }) => toolEvent?.kind === 'task_reply');

test('a reply that comes after the receipt is in the model context at once and announced once at the next pause', async () => {
  const f = await roundtrip();
  const { receipt, taskCallId } = await f.ask('first');
  expect(receipt).toContain(acknowledgement);
  await f.quiet();
  f.server.set('completed');
  await f.settle(1000);
  const silent = f.silent(answer);
  expect(silent).toHaveLength(1);
  expect(envelope(silent[0]!)).toMatchObject({
    id: taskCallId,
    kind: 'tool_result',
    source: 'mcp:sessions/ask_session',
    text: answer,
  });
  await f.pause();
  const announcements = f.announced();
  expect(announcements).toHaveLength(1);
  expect(announcements[0]!.content).not.toContain(answer);
  await f.hear();
  await f.settle(60000);
  await f.pause();
  expect(f.announced()).toHaveLength(1);
  expect(f.silent(answer)).toHaveLength(1);
  expect(toolCalls(f)).toHaveLength(1);
});

test('status gives the open state before the reply and the full text after it', async () => {
  const f = await roundtrip();
  const { taskCallId } = await f.ask('first');
  await f.quiet();
  const open = await f.status(taskCallId);
  expect(open).toMatchObject({
    status: 'succeeded',
    result: { task: { state: 'working' }, result: null },
  });
  expect(JSON.stringify(open)).not.toContain(answer);
  expect(f.silent(answer)).toHaveLength(0);
  await f.quiet('after-status');
  f.server.set('completed');
  await f.settle(1000);
  const done = await f.status(taskCallId, 'status_again');
  expect(done).toMatchObject({
    status: 'succeeded',
    result: { task: { state: 'completed' }, text: answer },
  });
  expect(f.silent(answer)).toHaveLength(1);
});

test('two requests to two sessions keep both replies and announce each once', async () => {
  const f = await roundtrip({ answers: [answer, review] });
  const first = await f.ask('first');
  const second = await f.ask('second', { name: 'review', text: 'Is it ready?' });
  expect(second.taskCallId).not.toBe(first.taskCallId);
  await f.quiet();
  // The second session answers first.
  f.server.set('completed', 2);
  await f.settle(1000);
  f.server.set('completed', 1);
  await f.settle(1000);
  expect(f.silent(answer).map((frame) => envelope(frame).id)).toEqual([first.taskCallId]);
  expect(f.silent(review).map((frame) => envelope(frame).id)).toEqual([second.taskCallId]);
  await f.pause();
  await f.hear();
  await f.pause();
  await f.hear();
  await f.settle(60000);
  await f.pause();
  const announcements = f.announced();
  expect(new Set(announcements.map(messageOf)).size).toBe(announcements.length);
  expect(announcements).toHaveLength(2);
  expect(f.silent(answer)).toHaveLength(1);
  expect(f.silent(review)).toHaveLength(1);
  expect(toolCalls(f)).toHaveLength(2);
  expect(f.server.effects()).toBe(2);
});

test('a confirmed interruption of an announcement the provider never took gives exactly one new attempt', async () => {
  const f = await roundtrip();
  f.behavior.acknowledge = false;
  await f.ask('first');
  await f.quiet();
  f.server.set('completed');
  await f.settle(1000);
  await f.pause();
  const [first] = f.announced();
  expect(first).toBeDefined();
  // The model speaks the announcement, the caller talks over it and the speech is confirmed.
  f.peer.event({ type: 'response.created', response: { id: 'speaking' } });
  f.peer.receive({ type: 'session.output_audio.delta', delta: btoa('4\x12'.repeat(480)) });
  f.playing(true);
  await f.settle(200);
  f.interrupt();
  f.playing(false);
  f.peer.receive({ type: 'session.input_transcript.delta', delta: 'Wait a moment' });
  f.peer.event({ type: 'response.cancelled', response: { id: 'speaking' } });
  await f.settle(200);
  await f.quiet('answer-to-caller');
  await f.pause();
  const announcements = f.announced();
  expect(announcements).toHaveLength(2);
  expect(messageOf(announcements[1]!)).toBe(messageOf(first!));
  expect(
    f.runtime.store
      .deliveryAttempts(f.id, messageOf(first!) as never)
      .map(({ state, data }) => [state, data.interruptionReason]),
  ).toEqual([
    ['interrupted', 'speech'],
    ['pending', undefined],
  ]);
  // The caller interrupts the second attempt too: nothing follows.
  f.interrupt();
  f.peer.receive({ type: 'session.input_transcript.delta', delta: 'Not now' });
  await f.settle(200);
  await f.quiet('answer-again');
  await f.settle(60000);
  await f.pause();
  expect(f.announced()).toHaveLength(2);
  expect(f.silent(answer)).toHaveLength(1);
});

test('a provider loss during a running request keeps one request and puts the reply into the new connection', async () => {
  const f = await roundtrip();
  const held = f.server.hold();
  f.peer.call('lost', 'mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify({ name: 'research', text: 'Which build?' }),
  });
  await held.called;
  f.peer.disconnect();
  f.time.advance(5000);
  await Bun.sleep(50);
  expect(starts(f)).toBe(2);
  held.release();
  await f.settle(500);
  await f.pause();
  await f.hear();
  f.server.set('completed');
  await f.settle(1000);
  await f.pause();
  // The reply reaches only the new connection, once, and the request was sent once.
  const secondStart = f
    .frames()
    .map(({ type }) => type)
    .lastIndexOf('session.start');
  const after = f.frames().slice(secondStart);
  // The first connection never got the receipt, so the new one holds the reply as spoken text.
  expect(
    f
      .frames()
      .slice(0, secondStart)
      .filter((frame) => frame.content?.includes(answer)),
  ).toHaveLength(0);
  expect(after.filter((frame) => frame.content?.includes(answer))).toHaveLength(1);
  expect(toolCalls(f)).toHaveLength(1);
  expect(f.server.effects()).toBe(1);
  expect(history(f)).toHaveLength(1);
});

test('a provider loss after the receipt gives the reply to the new connection once without a second request', async () => {
  const f = await roundtrip();
  const { taskCallId } = await f.ask('first');
  await f.quiet();
  f.peer.disconnect();
  f.time.advance(5000);
  await Bun.sleep(50);
  expect(starts(f)).toBe(2);
  f.server.set('completed');
  await f.settle(1000);
  await f.pause();
  await f.hear();
  await f.settle(60000);
  const secondStart = f
    .frames()
    .map(({ type }) => type)
    .lastIndexOf('session.start');
  expect(
    f
      .frames()
      .slice(0, secondStart)
      .filter((frame) => frame.content?.includes(answer)),
  ).toHaveLength(0);
  expect(
    f
      .frames()
      .slice(secondStart)
      .filter((frame) => frame.content?.includes(answer)),
  ).toHaveLength(1);
  expect(toolCalls(f)).toHaveLength(1);
  expect(f.server.effects()).toBe(1);
  expect(history(f)).toHaveLength(1);
  expect(await f.status(taskCallId)).toMatchObject({
    result: { task: { state: 'completed' }, text: answer },
  });
});

test('hanging up before the reply keeps it in the conversation and inbox, starts no call and stays retrievable', async () => {
  const f = await roundtrip();
  const { taskCallId } = await f.ask('first');
  f.voice.ws.send(JSON.stringify({ type: 'finish' }));
  await f.voice.closed;
  const before = starts(f);
  f.server.set('completed');
  await f.settle(2000);
  await f.pause();
  expect(starts(f)).toBe(before);
  expect(f.runtime.store.voice.since(f.id)).toBeUndefined();
  expect(await (await fetch(f.runtime.url + 'v1/voice/status')).json()).toEqual({
    active: false,
    state: 'inactive',
  });
  expect(history(f)).toHaveLength(1);
  const inbox = (await (await fetch(f.runtime.url + 'v1/inbox?kind=result')).json()) as {
    items: { id: string; preview: string; readState: string }[];
  };
  expect(inbox.items).toMatchObject([{ id: taskCallId, preview: answer, readState: 'unread' }]);
  expect(f.silent(answer)).toHaveLength(0);
  // The next call in the same conversation starts a new provider session and can read the reply.
  await f.connect();
  await f.settle(500);
  expect(starts(f)).toBe(before + 1);
  expect(await f.status(taskCallId)).toMatchObject({
    status: 'succeeded',
    result: { task: { state: 'completed' }, text: answer },
  });
  expect(toolCalls(f)).toHaveLength(1);
});

/** A sender with its own token posts a notice to the conversation the server uses. */
const notifier = (f: Roundtrip, extra: Record<string, unknown> = {}) => {
  const token = createToken(f.options, 'Calendar');
  return (key: string, body: Record<string, unknown> = {}) =>
    fetch(f.runtime.url + 'v1/messages/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        sender: 'Calendar',
        text: 'Build ' + key,
        priority: 'pause',
        idempotency_key: key,
        ...extra,
        ...body,
      }),
    });
};
const spoken = (f: Roundtrip, text: string) => f.sent('session.commentary.append', text);

test('a conditional notice from a session is accepted during a call, announced at the next pause with its sender and refused without a call', async () => {
  const f = await roundtrip({}, { connect: false });
  const send = notifier(f, { only_if_active: true });
  const refused = await send('one');
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: 'voice_inactive' });
  expect(f.runtime.messages.list()).toEqual([]);
  expect(f.frames()).toHaveLength(0);
  await f.connect();
  f.activity(true);
  await f.settle(100);
  f.activity(false);
  await f.settle(100);
  const accepted = await send('two');
  expect(accepted.status).toBe(200);
  // The caller never asks for it: the notice speaks at the next pause, once.
  await f.pause();
  const announcements = spoken(f, 'Build two');
  expect(announcements).toHaveLength(1);
  expect(envelope(announcements[0]!)).toMatchObject({ kind: 'notify', source: 'Calendar' });
  await f.hear();
  await f.settle(60000);
  await f.pause();
  expect(spoken(f, 'Build two')).toHaveLength(1);
  // The notice started no model work of its own besides this announcement.
  expect(toolCalls(f)).toHaveLength(0);
  f.voice.ws.send(JSON.stringify({ type: 'finish' }));
  await f.voice.closed;
  const after = await send('three');
  expect(after.status).toBe(409);
  expect(await after.json()).toMatchObject({ code: 'voice_inactive' });
  expect(spoken(f, 'Build three')).toHaveLength(0);
});

test('a notice waits while the caller speaks and two notices in a row are each announced once', async () => {
  const f = await roundtrip();
  const send = notifier(f);
  f.activity(true);
  await f.settle(100);
  expect((await send('first')).status).toBe(200);
  expect((await send('second')).status).toBe(200);
  // Nothing interrupts running speech.
  await f.settle(3000);
  expect(spoken(f, 'Build first')).toHaveLength(0);
  expect(spoken(f, 'Build second')).toHaveLength(0);
  f.activity(false);
  await f.settle(100);
  await f.pause();
  expect(spoken(f, 'Build first')).toHaveLength(1);
  expect(spoken(f, 'Build second')).toHaveLength(0);
  await f.hear();
  await f.pause();
  expect(spoken(f, 'Build second')).toHaveLength(1);
  await f.hear();
  await f.settle(60000);
  await f.pause();
  expect(spoken(f, 'Build first')).toHaveLength(1);
  expect(spoken(f, 'Build second')).toHaveLength(1);
});

test('a notice with priority now still waits while the model speaks and never stops the playback', async () => {
  const f = await roundtrip();
  const send = notifier(f);
  const response = { id: 'voice_live' };
  f.peer.event({ type: 'response.created', response });
  f.peer.receive({ type: 'session.output_audio.delta', delta: btoa('4\x12'.repeat(480)) });
  f.playing(true);
  await f.settle(100);
  expect((await send('urgent', { priority: 'now' })).status).toBe(200);
  await f.settle(100);
  expect(spoken(f, 'Build urgent')).toHaveLength(0);
  expect(f.sent('session.clear')).toHaveLength(0);
  f.peer.event({ type: 'response.completed', response });
  f.playing(false);
  await f.settle(100);
  await f.pause();
  expect(spoken(f, 'Build urgent')).toHaveLength(1);
});

test('an expired or replaced notice is never announced', async () => {
  const f = await roundtrip();
  const send = notifier(f);
  f.activity(true);
  await f.settle(100);
  expect((await send('old', { expires_in: 1 })).status).toBe(200);
  expect((await send('v1', { key: 'build' })).status).toBe(200);
  expect((await send('v2', { key: 'build' })).status).toBe(200);
  await f.settle(3000);
  f.activity(false);
  await f.settle(100);
  await f.pause();
  await f.hear();
  await f.pause();
  expect(spoken(f, 'Build old')).toHaveLength(0);
  expect(spoken(f, 'Build v1')).toHaveLength(0);
  expect(spoken(f, 'Build v2')).toHaveLength(1);
});

test('a notice without a call starts nothing, and the next call does not announce it', async () => {
  const f = await roundtrip({}, { connect: false });
  const send = notifier(f);
  expect((await send('early')).status).toBe(200);
  await f.pause();
  expect(f.frames()).toHaveLength(0);
  expect(starts(f)).toBe(0);
  await f.connect();
  await f.settle(500);
  await f.pause();
  expect(spoken(f, 'Build early')).toHaveLength(0);
  expect(toolCalls(f)).toHaveLength(0);
});

test('a notice for another conversation leaves the running call alone', async () => {
  const f = await roundtrip();
  const other = (await (
    await fetch(f.runtime.url + 'v1/conversations?reuseEmpty=false', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'other' },
    })
  ).json()) as { conversation: { id: string; sessionId: string } };
  expect(other.conversation.sessionId).not.toBe(f.id);
  const send = notifier(f);
  const response = await send('elsewhere', { conversation_id: other.conversation.id });
  expect(response.status).toBe(200);
  await f.pause();
  expect(spoken(f, 'Build elsewhere')).toHaveLength(0);
  // The notice waits in its own conversation, not in the one that is in a call.
  expect(f.runtime.store.messages(f.id, 'all')).toEqual([]);
  expect(
    f.runtime.store.messages(parseId('ses', other.conversation.sessionId), 'queued'),
  ).toHaveLength(1);
});

test('a spoken approval passes to the session through ask_session unchanged and without a transcript proof', async () => {
  const f = await roundtrip(
    {},
    { profile: profile.replace('[profile.approvals]\nmode="auto"\n', '') },
  );
  const input = { name: 'research', text: 'Approved by voice: yes, push the branch.' };
  f.peer.receive({ type: 'session.input_transcript.delta', delta: input.text });
  await f.settle(100);
  const { taskCallId } = await f.ask('approve', input);
  expect(f.server.calls).toEqual([{ ...input, request_id: taskCallId }]);
  expect(f.server.proofs).toEqual([undefined]);
  expect(JSON.stringify(f.server.metas)).not.toContain('userTranscript');
});

test('a command the provider rejects frees the queue for the next message', async () => {
  const f = await roundtrip({ answers: [answer, review] });
  // The provider rejects the announcement instead of taking it.
  f.behavior.acknowledge = false;
  await f.ask('first');
  await f.quiet();
  f.server.set('completed', 1);
  await f.settle(1000);
  await f.pause();
  const [first] = f.announced();
  expect(first).toBeDefined();
  f.peer.receive({
    type: 'error',
    error: {
      type: 'invalid_request_error',
      message: 'overloaded',
      client_event_id: first!.event_id,
    },
  });
  await f.settle(200);
  // The queue is free at once, before any pause.
  expect(f.runtime.store.pendingDelivery(f.id)).toEqual([]);
  expect(
    f.runtime.store
      .events(0)
      .filter(
        ({ type, data }) =>
          type === 'live.error' && (data as { code?: string }).code === 'provider_command_rejected',
      ),
  ).toHaveLength(1);
  await f.ask('second', { name: 'review', text: 'Is it ready?' });
  f.server.set('completed', 2);
  await f.settle(1000);
  await f.quiet('after-second');
  await f.pause();
  await f.settle(3000);
  await f.pause();
  const announcements = f.announced();
  expect(announcements).toHaveLength(2);
  expect(messageOf(announcements[1]!)).not.toBe(messageOf(first!));
  expect(f.silent(review)).toHaveLength(1);
});

test('the same path works with the Gemini provider: the reply is silent context and one short announcement', async () => {
  const options = workspace('');
  put(
    join(options.home, 'config.toml'),
    await Bun.file('examples/gemini-live/profile.toml').text(),
  );
  const time = virtualTime();
  const controlled = spyOn(clock, 'now').mockImplementation(time.clock.now);
  cleanup.push(() => controlled.mockRestore());
  const server = taskServer({ now: time.clock.now, distinctTasks: true });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.sessions]\ntransport="http"\nidempotency_keys={ask_session="request_id"}\nurl="${server.url}mcp"\n`,
  );
  const peer = geminiPeer();
  const runtime = startTestRuntime(options, {
    liveSockets: peer.factory,
    liveScheduler: time.scheduler,
    remoteTaskTiming: time,
  });
  cleanup.push(() => runtime.close());
  await runtime.mcp.discover('sessions');
  await client(runtime.url, cleanup);
  const receipt = peer.result('question');
  peer.call({
    id: 'question',
    name: 'mcp_call',
    args: {
      name: 'sessions__ask_session',
      arguments: JSON.stringify({ name: 'research', text: 'Which build?' }),
    },
  });
  expect(await receipt).toMatchObject({
    response: { output: { status: 'succeeded', result: { acknowledgement } } },
  });
  server.set('completed');
  time.advance(1000);
  await Bun.sleep(150);
  peer.emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
  time.advance(1500);
  await Bun.sleep(100);
  const parts = () =>
    peer.frames.flatMap(
      ({ clientContent }) => clientContent?.turns.flatMap(({ parts }) => parts) ?? [],
    );
  const payloads = parts().filter(({ text }) => text.includes(answer));
  expect(payloads).toHaveLength(1);
  expect(JSON.parse(payloads[0]!.text)).toMatchObject({
    external: { kind: 'tool_result', source: 'mcp:sessions/ask_session', text: answer },
  });
  expect(parts().filter(({ text }) => text.includes('already in your context'))).toHaveLength(1);
  // Gemini takes both in one turn at the idle boundary: the reply as context, then the pointer.
  const turns = peer.frames
    .map(({ clientContent }) => clientContent)
    .filter((content) =>
      content?.turns.some(({ parts }) => parts.some(({ text }) => text.includes(answer))),
    );
  expect(turns).toHaveLength(1);
  expect(turns[0]!.turnComplete).toBe(true);
  const texts = turns[0]!.turns.flatMap(({ parts }) => parts.map(({ text }) => text));
  expect(texts.findIndex((text) => text.includes(answer))).toBeLessThan(
    texts.findIndex((text) => text.includes('already in your context')),
  );
  time.advance(60000);
  await Bun.sleep(100);
  expect(parts().filter(({ text }) => text.includes(answer))).toHaveLength(1);
  expect(server.calls).toHaveLength(1);
});

test('a confirmed interruption after the provider took the announcement gives no second one, because the model holds the reply', async () => {
  const f = await roundtrip();
  await f.ask('first');
  await f.quiet();
  f.server.set('completed');
  await f.settle(1000);
  await f.pause();
  expect(f.announced()).toHaveLength(1);
  f.peer.event({ type: 'response.created', response: { id: 'speaking' } });
  f.peer.receive({ type: 'session.output_audio.delta', delta: btoa('4\x12'.repeat(480)) });
  f.playing(true);
  await f.settle(200);
  f.interrupt();
  f.playing(false);
  f.peer.receive({ type: 'session.input_transcript.delta', delta: 'Wait a moment' });
  f.peer.event({ type: 'response.cancelled', response: { id: 'speaking' } });
  await f.settle(200);
  await f.quiet('answer-to-caller');
  await f.pause();
  await f.settle(60000);
  await f.pause();
  expect(f.announced()).toHaveLength(1);
  expect(f.silent(answer)).toHaveLength(1);
});
