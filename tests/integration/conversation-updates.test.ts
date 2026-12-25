import { statusArgs, answerArgs } from '../fixtures/tool-args';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import { conversationId, OperatorInbox, ProjectInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  AgentSubmission,
  Conversation,
  ConversationFolder,
  ConversationSelection,
  ConversationView,
  ExternalEnvelope,
  JsonValue,
  MessageView,
  ModelProvider,
  ModelTurn,
  SessionId,
  TaskId,
} from '@ovh/core/contracts';
import { createToken, listTokens, revokeToken } from '@ovh/server';
import { clock, identity } from '../../packages/server/src/platform/runtime';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { taskServer, answer as remoteAnswer } from './mcp-task-peer';

afterEach(() => {
  pinned = undefined;
  for (const close of cleanup.splice(0).reverse()) close();
});

class FinishingAgent extends FakeAgent {
  submissions = 0;
  listener: ((event: AgentEvent) => void) | undefined;

  override submit(input: AgentSubmission) {
    this.submissions++;
    return super.submit(input);
  }

  override subscribe(listener: (event: AgentEvent) => void) {
    const remove = super.subscribe(listener);
    this.listener = listener;
    return () => {
      this.listener = undefined;
      remove();
    };
  }
}

function setup(
  adapter: 'gpt-live' | 'gemini-live',
  textModel?: ModelProvider,
  mcpUrl?: URL,
  betweenCalls = true,
  geminiModel = 'gemini-4-live',
) {
  const google = adapter === 'gemini-live';
  const model = google
    ? `model="${geminiModel}"`
    : 'model="test"\nvoice="nuri"\nresponsesModel="test"';
  const options = workspace(`[profile]
prompt="Help the caller with stored conversation updates."
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
${google ? 'transport = "websocket"' : ''}
betweenCallMessagesSpoken=${betweenCalls}
${model}
[profile.agents.worker]
backend="return-test"
[profile.summary]
adapter="responses"
debounceSeconds=1`);
  if (mcpUrl)
    put(
      join(options.home, 'mcp.toml'),
      `config_version=1
[servers.sessions]
transport="http"
url="${mcpUrl}mcp"`,
    );
  const token = createToken(options, 'worker');
  const gpt = provider();
  const gemini = geminiPeer();
  const agents: FinishingAgent[] = [];
  let summaryRequests = 0;
  const launch = () => {
    const runtime = start(options, {
      liveSockets: google ? gemini.factory : gpt.factory,
      ...(textModel ? { textModel } : {}),
      summaryTransport: {
        send() {
          summaryRequests++;
          return Promise.reject(new Error('Unexpected fixture summary request'));
        },
      },
      agents: {
        backends: new Map([
          [
            'return-test',
            ({ id }) => {
              const backend = new FinishingAgent(id);
              agents.push(backend);
              return { backend, connect: () => Promise.resolve() };
            },
          ],
        ]),
      },
    });
    let closed = false;
    const close = () => {
      if (!closed) runtime.close();
      closed = true;
    };
    cleanup.push(close);
    return { runtime, close };
  };
  return {
    ...launch(),
    options,
    launch,
    agents,
    token,
    summaryRequests: () => summaryRequests,
    frames: () => (google ? gemini.frames : gpt.requests),
    emit: (value: object) => gemini.emit(value),
    user(text: string, contribution?: string) {
      if (google) gemini.emit({ serverContent: { inputTranscription: { text } } });
      else
        gpt.receive({
          type: 'session.input_transcript.delta',
          delta: text,
          response_id: contribution,
        });
    },
    nextUserContribution() {
      if (google) {
        const inlineData = { mimeType: 'audio/pcm;rate=24000', data: btoa('\x01\0'.repeat(240)) };
        gemini.emit({ serverContent: { modelTurn: { parts: [{ inlineData }] } } });
        gemini.emit({
          serverContent: { turnComplete: true, interimInputTranscription: { text: '...' } },
        });
      }
    },
    playRecap(text: string) {
      const data = btoa('\x01\0'.repeat(240));
      if (google) {
        gemini.emit({
          serverContent: {
            outputTranscription: { text },
            modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] },
          },
        });
      } else {
        gpt.receive({ type: 'session.output_transcript.delta', delta: text });
        gpt.receive({ type: 'session.output_audio.delta', delta: data });
      }
    },
    confirmStop() {
      if (google) gemini.emit({ serverContent: { interrupted: true, turnComplete: true } });
    },
    async tool(id: string, name: string, input: JsonValue) {
      if (google) {
        const result = gemini.result(id);
        gemini.call({ id, name, args: input });
        return (await result).response.output;
      }
      const result = gpt.result(id);
      gpt.call(id, name, input);
      const { external } = JSON.parse((await result).item.output) as { external: ExternalEnvelope };
      return outcome(external);
    },
  };
}

type Runtime = ReturnType<typeof start>;

/** Conversation that receives the notices and questions a test sends. */
let pinned: SessionId | undefined;

async function send(
  app: { runtime: Runtime; token: string },
  kind: 'notify' | 'ask' | 'get' | 'cancel',
  value: object,
  status = 200,
) {
  const target =
    pinned && (kind === 'notify' || kind === 'ask')
      ? { conversation_id: conversationId(pinned) }
      : {};
  const response = await fetch(new URL(`v1/messages/${kind}`, app.runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${app.token}` },
    body: JSON.stringify({ ...target, ...value }),
  });
  const result = (await response.json()) as MessageView;
  expect(response.status).toBe(status);
  return result;
}

async function change(runtime: Runtime, path: string, key: string) {
  const response = await fetch(new URL(`v1/conversations${path}`, runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as ConversationSelection;
}

async function fileAndArchive(runtime: Runtime, id: SessionId) {
  const request = (path: string, method: 'POST' | 'PUT' | 'PATCH', body: object) =>
    fetch(new URL(`v1/conversations${path}`, runtime.url), {
      method,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'archive-origin' },
      body: JSON.stringify(body),
    });
  const created = await request('/folders', 'POST', { name: 'Website' });
  expect(created.status).toBe(200);
  const folder = (await created.json()) as ConversationFolder;
  const moved = await request(`/${conversationId(id)}/folder`, 'PUT', { folderId: folder.id });
  expect(moved.status).toBe(200);
  const archived = await request(`/${conversationId(id)}/organization`, 'PATCH', {
    archived: true,
  });
  expect(archived.status).toBe(200);
  expect((await archived.json()) as Conversation).toMatchObject({
    sessionId: id,
    conversationFolder: folder,
    archived: true,
  });
  return folder;
}

async function history(runtime: Runtime, id: SessionId) {
  const response = await fetch(new URL(`v1/conversations/${conversationId(id)}`, runtime.url));
  expect(response.status).toBe(200);
  return ((await response.json()) as ConversationView).entries;
}

async function until(predicate: () => boolean) {
  const end = Date.now() + 2000;
  while (!predicate() && Date.now() < end) await Bun.sleep(10);
  expect(predicate()).toBe(true);
}

const answer = 'Tests finished with 42 passing.';
const question = 'Which branch should receive the report?';
const overview = { view: 'overview', offset: null, id: null };

function finishAgents(
  app: ReturnType<typeof setup>,
  a: SessionId,
  taskId: TaskId,
  output = answer,
) {
  const state = app.runtime.store.record(taskId)!;
  const { agentId, backendGen, taskGeneration } = state.data as {
    agentId: AgentEvent['agentId'];
    backendGen: number;
    taskGeneration?: number;
  };
  app.agents.find((agent) => agent.listAgents().includes(agentId))!.listener!({
    type: 'completed',
    agentId,
    backendGen,
    taskId,
    ...(taskGeneration ? { taskGeneration } : {}),
    output,
  });
  expect(app.runtime.store.record(taskId)).toMatchObject({
    sessionId: a,
    state: 'completed',
    data: { output },
  });
}

async function buildAbsence(app: ReturnType<typeof setup>, a: SessionId, taskId: TaskId) {
  const target = { task_id: taskId, conversation_id: conversationId(a), sender: 'Worker' };
  const notices = { ...target, priority: 'pause' };
  await send(
    app,
    'notify',
    { ...notices, shared_topic: 'location', text: 'Task-only source' },
    400,
  );
  for (let n = 0; n < 20; n++)
    await send(app, 'notify', {
      ...notices,
      text: `Old progress ${n}`,
      idempotency_key: `progress-${n}`,
    });
  const outdated = await send(app, 'ask', {
    ...target,
    question: 'Did the window close?',
    expires_in: 0.02,
    idempotency_key: 'expired',
  });
  const current = {
    ...target,
    question,
    idempotency_key: 'current',
    options: [{ id: 'release', label: 'Use release.' }],
  };
  const fresh = await send(app, 'ask', current);
  finishAgents(app, a, taskId);
  await send(app, 'notify', { ...notices, text: 'Late progress', idempotency_key: 'late' }, 409);
  expect((await send(app, 'ask', current)).message.id).toBe(fresh.message.id);
  return { outdated, fresh };
}

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  for (const betweenCalls of [false, true])
    test(`${adapter} reads stored outcomes on request and delivers between-call questions only when enabled=${betweenCalls}`, async () => {
      const app = setup(adapter, undefined, undefined, betweenCalls);
      const a = app.runtime.messages.ports.sessionId;
      const first = await client(app.runtime.url, cleanup);
      const attempt = { agent: 'worker', prompt: 'Run the test suite', idempotency_key: 'suite' };
      const accepted = outcome(await app.runtime.tools.invoke('agent_submit', attempt));
      expect(accepted.status).toBe('succeeded');
      const { taskId } = accepted.result as { taskId: TaskId };
      await until(() => app.agents[0]!.submissions === 1);
      first.ws.send(JSON.stringify({ type: 'finish' }));
      await first.closed;
      const {
        conversation: { sessionId: b },
      } = await change(app.runtime, '', 'new');
      const other = await client(app.runtime.url, cleanup);
      const archived = await fetch(
        new URL(`v1/conversations/${conversationId(a)}/organization`, app.runtime.url),
        { method: 'PATCH', body: JSON.stringify({ archived: true }) },
      );
      expect(archived.status).toBe(200);
      expect((await archived.json()) as Conversation).toMatchObject({
        sessionId: a,
        archived: true,
      });
      const { outdated, fresh } = await buildAbsence(app, a, taskId);
      expect(await history(app.runtime, b)).toEqual([]);
      expect(app.frames().some((frame) => JSON.stringify(frame).includes('Old progress'))).toBe(
        false,
      );
      await until(() => app.runtime.store.record(outdated.message.id)?.state === 'expired');
      app.runtime.store.transcript(a, {
        role: 'user',
        origin: 'voice',
        hearing: 'received',
        text: 'Earlier discussion.',
      });
      app.close();
      await other.closed;
      const { runtime } = app.launch();
      expect(runtime.messages.ports.sessionId).toBe(b);
      expect(outcome(await runtime.tools.invoke('conversation_updates', overview)).result).toEqual({
        since: null,
        results: { sinceCallEnd: {}, earlier: {}, unclassified: {} },
        openQuestions: 0,
      });
      const selection = await change(runtime, `/${conversationId(a)}/resume`, 'return');
      expect(selection.conversation.archived).toBe(true);
      const offset = app.frames().length;
      const back = await client(runtime.url, cleanup, selection.audio.hello);
      // Give the idle relay a full pause in which it could try to announce the inbox.
      await Bun.sleep(1250);
      const startup = JSON.stringify(app.frames().slice(offset));
      expect(startup).toContain('conversation_updates');
      for (const hidden of ['Old progress', answer, 'Did the window close?'])
        expect(startup).not.toContain(hidden);
      expect(app.summaryRequests()).toBe(0);
      expect(startup.includes(question)).toBe(betweenCalls);
      expect(runtime.store.deliveryAttempts(a, fresh.message.id)).toHaveLength(
        Number(betweenCalls),
      );

      app.user('What happened while I was away?');
      expect(await app.tool('overview', 'conversation_updates', overview)).toMatchObject({
        status: 'succeeded',
        result: { results: { sinceCallEnd: { completed: 1 }, earlier: {} }, openQuestions: 1 },
      });
      expect(
        await app.tool('results', 'conversation_updates', { ...overview, view: 'results' }),
      ).toMatchObject({
        result: { items: [{ taskId, source: 'worker', state: 'completed' }], nextOffset: null },
      });
      expect(
        await app.tool('questions', 'conversation_updates', { ...overview, view: 'questions' }),
      ).toMatchObject({
        result: {
          items: [{ id: fresh.message.id, taskId, preview: question }],
          nextOffset: null,
        },
      });
      expect(
        await app.tool('notices', 'conversation_updates', { ...overview, view: 'notices' }),
      ).toMatchObject({ result: { items: [], nextOffset: null } });
      expect(await app.tool('report', 'status', statusArgs(taskId))).toMatchObject({
        result: { output: answer, state: 'completed' },
      });

      const recap = 'The tests finished, and one question is still open.';
      // Relayed audio is recorded per packet, reflected WebRTC output as activity only.
      const output = adapter === 'gemini-live' ? 'playback.received' : 'live.outputActivity';
      const chunks = runtime.store.eventCount(a, output);
      app.playRecap(recap);
      await until(() => runtime.store.eventCount(a, output) === chunks + 1);
      const { clientGen, providerGen, playbackEpoch } = runtime.store.session(a);
      const interruptCount = runtime.store.eventCount(a, 'playback.interrupted');
      back.ws.send(
        JSON.stringify({
          type: 'clear',
          clientGen,
          providerGen,
          playbackEpoch: playbackEpoch + 1,
          rendered: 0,
          discarded: 240,
          reason: 'manual',
        }),
      );
      await until(() => runtime.store.eventCount(a, 'playback.interrupted') === interruptCount + 1);
      app.confirmStop();
      expect(
        await app.tool('ask-again', 'conversation_updates', {
          ...overview,
          view: 'questions',
          id: fresh.message.id,
        }),
      ).toMatchObject({
        result: { text: question, id: fresh.message.id },
      });
      expect(
        await app.tool('answer', 'answer', answerArgs(fresh.message.id, { text: 'Use main.' })),
      ).toMatchObject({ result: { requestId: fresh.details.requestId, text: 'Use main.' } });
      expect(
        await send({ runtime, token: app.token }, 'get', { message_id: fresh.message.id }),
      ).toMatchObject({
        message: { state: 'answered' },
        details: { answer: { text: 'Use main.' } },
      });
      expect(runtime.store.record(outdated.message.id)?.state).toBe('expired');
      const entries = await history(runtime, a);
      expect(entries.find(({ text }) => text === recap)).toMatchObject({
        hearing: adapter === 'gemini-live' ? 'interrupted' : 'uncertain',
      });
      expect(entries.filter((entry) => entry.toolEvent?.kind === 'agent_result')).toMatchObject([
        { taskId, text: answer, hearing: 'uncertain', toolEvent: { state: 'completed' } },
      ]);
      expect(entries.filter(({ messageId }) => messageId === fresh.message.id)).toMatchObject([
        { requestId: fresh.details.requestId, text: question, hearing: 'uncertain' },
      ]);
      expect(app.agents.reduce((total, backend) => total + backend.submissions, 0)).toBe(1);
      expect(runtime.store.messages(b)).toHaveLength(0);
      expect(runtime.store.conversations.get(app.options.cwd, conversationId(a)).archived).toBe(
        true,
      );
    }, 10000);

  test(`${adapter} distinguishes two equal titles across the last hangup`, async () => {
    const app = setup(adapter);
    const a = app.runtime.messages.ports.sessionId;
    const first = await client(app.runtime.url, cleanup);
    const submit = async (key: string, count: number) => {
      const { result } = outcome(
        await app.runtime.tools.invoke('agent_submit', {
          agent: 'worker',
          prompt: 'Check the build',
          idempotency_key: key,
        }),
      );
      await until(() => app.agents[0]!.submissions === count);
      return (result as { taskId: TaskId }).taskId;
    };
    const early = await submit('early', 1);
    finishAgents(app, a, early);
    const unclassified = await app.tool('before-hangup', 'conversation_updates', overview);
    expect(unclassified).toMatchObject({
      result: { since: null, results: { sinceCallEnd: {}, unclassified: { completed: 1 } } },
    });
    expect(await app.tool('early-report', 'status', statusArgs(early))).toMatchObject({
      result: { state: 'completed', output: answer },
    });
    const late = await submit('late', 2);
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    const end = app.runtime.store.voice.lastCallEnd(a);
    expect(end).toBeDefined();
    finishAgents(app, a, late);
    app.close();
    const { runtime } = app.launch();
    const back = await client(runtime.url, cleanup);
    app.user('What was completed since I hung up?');
    expect(await app.tool('returned-overview', 'conversation_updates', overview)).toMatchObject({
      result: {
        since: end!.time,
        results: { sinceCallEnd: { completed: 1 }, earlier: { completed: 1 }, unclassified: {} },
      },
    });
    const recent = { ...overview, view: 'results' };
    const outcomePage = await app.tool('since-hangup', 'conversation_updates', recent);
    expect(outcomePage).toMatchObject({
      result: {
        items: [{ taskId: late, title: 'Check the build', period: 'sinceCallEnd' }],
        nextOffset: null,
      },
    });
    expect(
      await app.tool('earlier-history', 'conversation_updates', { ...overview, view: 'history' }),
    ).toMatchObject({
      result: {
        items: [
          { taskId: late, period: 'sinceCallEnd' },
          { taskId: early, period: 'earlier' },
        ],
        nextOffset: null,
      },
    });
    back.ws.close();
    await back.closed;
    const token = back.welcome?.resumeToken;
    expect(token).toBeDefined();
    await client(runtime.url, cleanup, { type: 'hello', version: 1, resumeToken: token! });
    expect(runtime.store.voice.lastCallEnd(a)).toEqual(end);
    const repeated = await app.tool('after-reconnect', 'conversation_updates', recent);
    expect(repeated.result).toEqual(outcomePage.result);
    expect(app.agents.reduce((total, backend) => total + backend.submissions, 0)).toBe(2);
  }, 10000);
}

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} refreshes live notice facts and reads their history on request`, async () => {
    let now = Date.now();
    const controlled = spyOn(clock, 'now').mockImplementation(() => new Date(now).toISOString());
    try {
      const app = setup(adapter);
      const session = app.runtime.store.events(0)[0]!.sessionId;
      const task = outcome(
        await app.runtime.tools.invoke('agent_submit', {
          agent: 'worker',
          prompt: 'Run the test suite',
          idempotency_key: 'independent-suite',
        }),
      );
      expect(task.status).toBe('succeeded');
      const { taskId } = task.result as { taskId: TaskId };
      await until(() => app.agents[0]!.submissions === 1);
      finishAgents(app, session, taskId);
      const completed = app.runtime.store.record(taskId)!;
      if (!('conversationId' in completed)) throw new Error('Expected completed task');
      app.runtime.store.putRecord({
        ...completed,
        data: { ...completed.data, noticePending: false },
      });
      pinned = session;
      const second = createToken(app.options, 'independent');
      const call = await client(app.runtime.url, cleanup);
      expect(JSON.stringify(app.frames())).toContain('Previously delivered notices');
      const before = app.frames().length;
      const postNotice = (token: string, text: string, expires_in?: number) =>
        send({ runtime: app.runtime, token }, 'notify', {
          sender: 'Shared name',
          priority: 'silent',
          key: 'location',
          idempotency_key: text,
          text,
          expires_in,
        });
      const old = await postNotice(app.token, 'Earlier office');
      const independent = await postNotice(second, 'Independent office');
      expect(app.frames()).toHaveLength(before);
      const notices = { ...overview, view: 'notices' };
      const read = (label: string, input: JsonValue = notices) =>
        app.tool(label, 'conversation_updates', input);
      expect(await read('before-correction')).toMatchObject({
        result: {
          items: [
            { id: independent.message.id, preview: independent.details.text },
            { id: old.message.id, preview: old.details.text, validity: 'current' },
          ],
        },
      });
      const current = await postNotice(app.token, 'Office until the deadline', 1);
      expect(current.details.sourceRef).toBe(old.details.sourceRef);
      expect(current.details.sourceRef).not.toBe(independent.details.sourceRef);
      const questionView = await send(app, 'ask', {
        sender: 'Shared name',
        question,
        idempotency_key: 'separate-question',
        expires_in: 60,
      });
      const callerText = 'Where should I plan the meeting now?';
      const typedOffset = app.frames().length;
      const typed = await fetch(
        new URL(`v1/conversations/${conversationId(session)}/messages`, app.runtime.url),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-location' },
          body: JSON.stringify({ text: callerText }),
        },
      );
      expect(typed.status).toBe(200);
      await until(() => JSON.stringify(app.frames().slice(typedOffset)).includes(callerText));
      const updated = await read('after-correction');
      expect(updated).toMatchObject({
        result: {
          items: [
            {
              id: current.message.id,
              preview: current.details.text,
              expiresAt: current.details.expiresAt,
            },
            { id: independent.message.id, preview: independent.details.text },
          ],
        },
      });
      expect(JSON.stringify(updated)).not.toContain(old.details.text);
      const historic = { ...overview, view: 'notice_history' };
      expect(await read('read-superseded', { ...historic, id: old.message.id })).toMatchObject({
        result: {
          source: 'Shared name',
          sourceRef: old.details.sourceRef,
          createdAt: old.details.createdAt,
          validity: 'superseded',
          text: old.details.text,
        },
      });
      const after = app.frames().length;
      now += 1000;
      expect((await postNotice(app.token, current.details.text, 1)).validity).toBe('expired');
      expect(app.frames()).toHaveLength(after);
      expect(app.summaryRequests()).toBe(0);
      expect(await read('after-deadline')).toMatchObject({
        result: {
          items: [{ id: independent.message.id, preview: independent.details.text }],
          nextOffset: null,
        },
      });
      expect(await read('read-expired', { ...historic, id: current.message.id })).toMatchObject({
        result: {
          sourceRef: current.details.sourceRef,
          createdAt: current.details.createdAt,
          expiresAt: current.details.expiresAt,
          validity: 'expired',
          text: current.details.text,
        },
      });
      expect(
        await read('questions-after-deadline', { ...overview, view: 'questions' }),
      ).toMatchObject({
        result: { items: [{ id: questionView.message.id }] },
      });
      expect(await app.tool('completed-task', 'status', statusArgs(taskId))).toMatchObject({
        result: { output: answer, state: 'completed' },
      });
      await send({ runtime: app.runtime, token: second }, 'cancel', {
        message_id: independent.message.id,
      });
      expect(await read('after-withdrawal')).toMatchObject({ result: { items: [] } });
      expect(
        await read('read-withdrawn', { ...historic, id: independent.message.id }),
      ).toMatchObject({
        result: {
          validity: 'withdrawn',
          text: independent.details.text,
          sourceRef: independent.details.sourceRef,
        },
      });
      call.ws.send(JSON.stringify({ type: 'finish' }));
      await call.closed;
      app.close();
      const reopened = app.launch().runtime;
      const saved = await history(reopened, session);
      for (const notice of [old, current])
        expect(saved.filter(({ messageId }) => messageId === notice.message.id)).toMatchObject([
          { text: notice.details.text },
        ]);
    } finally {
      controlled.mockRestore();
    }
  });
}

const inbox = statusArgs(null, { view: 'unread' });

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} recalls a late result and answers an open question from an archived conversation`, async () => {
    const app = setup(adapter);
    const a = app.runtime.messages.ports.sessionId;
    const first = await client(app.runtime.url, cleanup);
    const accepted = outcome(
      await app.runtime.tools.invoke('agent_submit', {
        agent: 'worker',
        prompt: 'Run the test suite',
        idempotency_key: 'shared-suite',
      }),
    );
    expect(accepted.status).toBe('succeeded');
    const { taskId } = accepted.result as { taskId: TaskId };
    await until(() => app.agents[0]!.submissions === 1);
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    const {
      conversation: { sessionId: b },
    } = await change(app.runtime, '', 'new');
    const { outdated, fresh } = await buildAbsence(app, a, taskId);
    await until(() => app.runtime.store.record(outdated.message.id)?.state === 'expired');
    app.close();
    const { runtime } = app.launch();
    expect(runtime.messages.ports.sessionId).toBe(b);
    const before = app.frames().length;
    const call = await client(runtime.url, cleanup);
    expect(JSON.stringify(app.frames().slice(before))).not.toContain(answer);
    expect(JSON.stringify(app.frames().slice(before))).not.toContain(question);
    expect(runtime.store.conversations.history(b)).toEqual([]);
    const folder = await fileAndArchive(runtime, a);
    expect(runtime.store.conversations.selected(app.options.cwd)).toBe(b);
    expect(call.ws.readyState).toBe(WebSocket.OPEN);

    app.user('What happened while I was away?');
    const recap = await app.tool('recap', 'status', inbox);
    expect(recap).toMatchObject({
      result: {
        results: {
          items: [
            {
              id: taskId,
              preview: answer,
              period: 'sinceCallEnd',
              origin: { conversationId: conversationId(a) },
            },
          ],
          nextOffset: null,
        },
        questions: { items: [{ id: fresh.message.id, preview: question }], nextOffset: null },
      },
    });
    expect(JSON.stringify(recap)).not.toContain('Old progress');
    // Progress of a finished task gives way to its outcome in every conversation.
    const reader = new ProjectInbox(runtime.messages);
    const notices = { topic: null, id: null, offset: null } as const;
    expect(JSON.stringify(reader.read({ ...notices, view: 'shared_notices' }))).not.toContain(
      'Old progress',
    );
    const history = reader.read({ ...notices, view: 'notice_history' }) as {
      items: { preview: string; validity: string; taskId: string }[];
    };
    expect(history.items[0]).toMatchObject({
      preview: 'Old progress 19',
      validity: 'superseded',
      taskId,
    });
    expect(runtime.store.conversations.inbox.preferences.state(fresh.message.id, 0)).toBe('read');
    expect(runtime.store.record(fresh.message.id)?.state).toBe('queued');
    const spoken = 'The tests passed. One question is still open.';
    app.playRecap(spoken);
    await until(() => runtime.store.conversations.history(b).some(({ text }) => text === spoken));
    const interrupts = runtime.store.eventCount(b, 'playback.interrupted');
    const { clientGen, providerGen, playbackEpoch } = runtime.store.session(b);
    call.ws.send(
      JSON.stringify({
        type: 'clear',
        clientGen,
        providerGen,
        playbackEpoch: playbackEpoch + 1,
        rendered: 0,
        discarded: 240,
        reason: 'manual',
      }),
    );
    await until(() => runtime.store.eventCount(b, 'playback.interrupted') === interrupts + 1);
    app.confirmStop();

    app.user('Do not ', 'overlapping-selection');
    await until(() =>
      runtime.store.conversations.history(b).some(({ text }) => text === 'Do not '),
    );
    const details = await app.tool('read-question', 'status', statusArgs(fresh.message.id));
    expect(details).toMatchObject({
      result: {
        available: true,
        text: question,
        source: 'Worker',
        origin: { conversationId: conversationId(a) },
      },
    });
    expect(
      await app.tool('read-question-again', 'status', statusArgs(fresh.message.id)),
    ).toMatchObject({
      result: { options: [{ id: 'release', label: 'Use release.' }] },
    });
    const reply = answerArgs(fresh.message.id, { text: 'Use main.' });
    expect(await app.tool('unsupported', 'answer', reply)).toMatchObject({ status: 'failed' });
    expect(await app.tool('answer-from-quote', 'answer', reply)).toMatchObject({
      status: 'failed',
    });
    app.user('Use main.', 'overlapping-selection');
    await until(() =>
      runtime.store.conversations.history(b).some(({ text }) => text === 'Use main.'),
    );
    expect(await app.tool('answer-overlapping-selection', 'answer', reply)).toMatchObject({
      status: 'failed',
    });
    expect(runtime.store.record(fresh.message.id)?.state).toBe('queued');

    const readback =
      'Worker asked which branch should receive the report in the earlier conversation.';
    app.playRecap(readback);
    await until(() => runtime.store.conversations.history(b).some(({ text }) => text === readback));
    app.nextUserContribution();
    const corrected = 'Do not use main. Use release.';
    app.user('Do not use main. ', 'correction');
    app.user('Use release.', 'correction');
    await until(() =>
      runtime.store.conversations
        .history(b)
        .some(({ text, role }) => role === 'user' && text === 'Use release.'),
    );
    expect(await app.tool('answer-contrary', 'answer', reply)).toMatchObject({
      status: 'failed',
    });
    expect(runtime.store.record(fresh.message.id)?.state).toBe('queued');
    expect(
      await app.tool(
        'answer-truncated',
        'answer',
        answerArgs(fresh.message.id, { text: 'Use release.' }),
      ),
    ).toMatchObject({ status: 'failed' });
    const exact = answerArgs(fresh.message.id, { text: corrected });
    expect(await app.tool('answer-inbox', 'answer', exact)).toMatchObject({
      result: { requestId: fresh.details.requestId, outcome: 'answered', text: corrected },
    });
    expect(await app.tool('answer-again', 'answer', reply)).toMatchObject({
      status: 'failed',
    });
    expect(
      await send({ runtime, token: app.token }, 'get', { message_id: fresh.message.id }),
    ).toMatchObject({
      message: { state: 'answered', sessionId: a },
      details: { answer: { text: corrected } },
    });
    expect(await app.tool('recap-again', 'status', inbox)).toMatchObject({
      result: { results: { items: [] }, questions: { items: [] } },
    });
    expect(runtime.store.conversations.inbox.preferences.state(fresh.message.id, 0)).toBe('read');
    expect(runtime.store.conversations.selected(app.options.cwd)).toBe(b);
    expect(runtime.store.conversations.get(app.options.cwd, conversationId(a))).toMatchObject({
      archived: true,
      conversationFolder: folder,
    });
    expect(call.ws.readyState).toBe(WebSocket.OPEN);
    expect(runtime.store.messages(b)).toHaveLength(0);
    expect(
      JSON.stringify(runtime.store.events(0).filter(({ sessionId }) => sessionId === b)),
    ).not.toContain(question);
    expect(JSON.stringify(runtime.store.conversations.history(b))).not.toContain(answer);
    expect(app.summaryRequests()).toBe(0);
    expect(app.agents.reduce((total, backend) => total + backend.submissions, 0)).toBe(1);
  });
}

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} uses only relevant shared notices and answers one of two equal questions`, async () => {
    let now = Date.now();
    const controlled = spyOn(clock, 'now').mockImplementation(() => new Date(now).toISOString());
    try {
      const app = setup(adapter);
      const a = app.runtime.messages.ports.sessionId;
      pinned = a;
      const second = createToken(app.options, 'second');
      const same = { sender: 'Planner', idempotency_key: 'same-question', question };
      const firstQuestion = await send(app, 'ask', same);
      const secondQuestion = await send({ runtime: app.runtime, token: second }, 'ask', same);
      expect(firstQuestion.details.sourceRef).not.toBe(secondQuestion.details.sourceRef);
      expect(firstQuestion.message.id).not.toBe(secondQuestion.message.id);
      expect((await send(app, 'ask', same)).message.id).toBe(firstQuestion.message.id);
      await send(app, 'get', { message_id: secondQuestion.message.id }, 400);
      now += 10 * 86_400_000;

      const {
        conversation: { sessionId: b },
      } = await change(app.runtime, '', 'new');
      const call = await client(app.runtime.url, cleanup);
      const before = app.frames().length;
      const notice = { sender: 'Planner', priority: 'silent', expires_in: 3600 };
      const privateText = 'Private stop: railway depot.';
      const unrelatedText = 'Recipe: add juniper berries.';
      const privateNotice = await send(app, 'notify', { ...notice, text: privateText });
      const unrelated = await send(app, 'notify', {
        ...notice,
        shared_topic: 'recipes',
        text: unrelatedText,
      });
      const previous = await send(app, 'notify', {
        ...notice,
        shared_topic: 'location',
        key: 'city',
        text: 'Today in Bonn.',
      });
      const current = await send(app, 'notify', {
        ...notice,
        shared_topic: 'location',
        key: 'city',
        text: 'Today in Mainz.',
      });
      expect(app.frames()).toHaveLength(before);
      expect(app.summaryRequests()).toBe(0);
      expect(app.runtime.store.record(firstQuestion.message.id)?.state).toBe('queued');

      app.user('What would be a good plan for today?');
      const location = statusArgs(null, { view: 'notices', topic: 'location' });
      const result = await app.tool('location-for-plan', 'status', location);
      expect(result).toMatchObject({
        result: {
          items: [
            {
              id: current.message.id,
              preview: current.details.text,
              source: 'Planner',
              sourceRef: current.details.sourceRef,
              topic: 'location',
              time: current.details.createdAt,
              expiresAt: current.details.expiresAt,
              validity: 'current',
              origin: { conversationId: conversationId(a) },
            },
          ],
          nextOffset: null,
        },
      });
      for (const text of [privateText, unrelatedText, 'Today in Bonn.', question])
        expect(JSON.stringify(result)).not.toContain(text);
      expect(app.runtime.store.record(secondQuestion.message.id)?.state).toBe('queued');
      const { preferences } = app.runtime.store.conversations.inbox;
      expect(preferences.state(current.message.id, 0)).toBe('read');
      for (const omitted of [privateNotice, unrelated, previous])
        expect(preferences.state(omitted.message.id, 0)).toBe('unread');

      now += 86_400_000;
      app.user('What should I do today?');
      expect(await app.tool('location-tomorrow', 'status', location)).toMatchObject({
        result: { items: [] },
      });
      app.user('What did the planner say about yesterday’s location?');
      expect(
        await app.tool('old-location', 'status', statusArgs(current.message.id)),
      ).toMatchObject({ result: { validity: 'expired', text: current.details.text } });

      call.ws.send(JSON.stringify({ type: 'finish' }));
      await call.closed;
      app.close();
      const { runtime } = app.launch();
      await client(runtime.url, cleanup);
      app.user('Are any questions still open?');
      expect(await app.tool('equal-questions', 'status', inbox)).toMatchObject({
        result: { questions: { nextOffset: null } },
      });
      const open = await app.tool(
        'same-questions-again',
        'status',
        statusArgs(null, { view: 'history' }),
      );
      const items = (open.result as { questions: { items: { id: string; sourceRef: string }[] } })
        .questions.items;
      expect(
        items
          .map(({ id, sourceRef }) => ({ id, sourceRef }))
          .sort((x, y) => x.id.localeCompare(y.id)),
      ).toEqual(
        [firstQuestion, secondQuestion]
          .map(({ message, details }) => ({
            id: message.id,
            sourceRef: details.sourceRef!,
          }))
          .sort((x, y) => x.id.localeCompare(y.id)),
      );
      await app.tool('read-selected', 'status', statusArgs(secondQuestion.message.id));
      const reply = (text: string) => answerArgs(secondQuestion.message.id, { text });
      app.nextUserContribution();
      app.user('Use -4.', 'signed');
      await until(() =>
        runtime.store.conversations.history(b).some(({ text }) => text === 'Use -4.'),
      );
      expect(await app.tool('removed-sign', 'answer', reply('Use 4.'))).toMatchObject({
        status: 'failed',
      });
      app.nextUserContribution();
      app.user('Use release.', 'next');
      await until(() =>
        runtime.store.conversations.history(b).some(({ text }) => text === 'Use release.'),
      );
      expect(
        await app.tool('combined-answers', 'answer', reply('Use -4.Use release.')),
      ).toMatchObject({ status: 'failed' });
      expect(runtime.store.record(secondQuestion.message.id)?.state).toBe('queued');
      app.playRecap('Which value do you mean?');
      await until(() =>
        runtime.store.conversations
          .history(b)
          .some(({ text }) => text === 'Which value do you mean?'),
      );
      app.nextUserContribution();
      const complete = 'Use -4. ' + 'Größe 🎵 '.repeat(400) + 'Ende.';
      app.user(complete, 'confirmed');
      await until(() =>
        runtime.store.conversations.history(b).some(({ text }) => text === complete),
      );
      expect(await app.tool('answer-selected', 'answer', reply(complete))).toMatchObject({
        result: { requestId: secondQuestion.details.requestId, text: complete },
      });
      expect(runtime.store.record(firstQuestion.message.id)?.state).toBe('queued');
      expect(runtime.store.record(secondQuestion.message.id)?.state).toBe('answered');
      expect(runtime.store.conversations.selected(app.options.cwd)).toBe(b);
      expect(runtime.store.messages(b)).toHaveLength(0);
      expect(app.agents.every((backend) => backend.submissions === 0)).toBe(true);
    } finally {
      controlled.mockRestore();
    }
  });
}

test('inbox distinguishes outcomes for the same task title in two equally named conversations', async () => {
  const app = setup('gpt-live');
  const a = app.runtime.messages.ports.sessionId;
  async function submit(owner: SessionId, key: string, count: number) {
    app.runtime.store.conversations.rename(app.options.cwd, conversationId(owner), 'Website');
    const call = await client(app.runtime.url, cleanup);
    const accepted = outcome(
      await app.runtime.tools.invoke('agent_submit', {
        agent: 'worker',
        prompt: 'Check the build',
        idempotency_key: key,
      }),
    );
    expect(accepted.status).toBe('succeeded');
    const task = (accepted.result as { taskId: TaskId }).taskId;
    await until(() => {
      const current = app.runtime.store.record(task);
      return count === 1 ? current?.state === 'running' : current?.state === 'queued';
    });
    call.ws.send(JSON.stringify({ type: 'finish' }));
    await call.closed;
    return (accepted.result as { taskId: TaskId }).taskId;
  }
  const taskA = await submit(a, 'first-website', 1);
  const {
    conversation: { sessionId: b },
  } = await change(app.runtime, '', 'second-website');
  const taskB = await submit(b, 'second-website', 2);
  const {
    conversation: { sessionId: c },
  } = await change(app.runtime, '', 'third-conversation');
  await client(app.runtime.url, cleanup);
  finishAgents(app, a, taskA);
  await until(() => app.runtime.store.record(taskB)?.state === 'running');
  finishAgents(app, b, taskB);
  const all = await app.tool('two-outcomes', 'status', inbox);
  expect(all).toMatchObject({
    result: {
      results: {
        items: [
          {
            id: taskB,
            subject: 'Check the build',
            origin: { title: 'Website', conversationId: conversationId(b) },
          },
          {
            id: taskA,
            subject: 'Check the build',
            origin: { title: 'Website', conversationId: conversationId(a) },
          },
        ],
      },
    },
  });
  expect(await app.tool('local-tasks', 'status', statusArgs(null, { offset: 0 }))).toMatchObject({
    result: { tasks: [] },
  });
  expect(app.runtime.store.conversations.selected(app.options.cwd)).toBe(c);
  expect(app.agents.reduce((total, backend) => total + backend.submissions, 0)).toBe(2);
});

test('inbox rechecks withdrawal, sender credential and working folder at the source', async () => {
  const app = setup('gpt-live');
  const a = app.runtime.messages.ports.sessionId;
  pinned = a;
  const second = createToken(app.options, 'second');
  const fresh = await send(app, 'ask', {
    sender: 'Worker',
    question,
    idempotency_key: 'current',
  });
  const revoked = await send({ runtime: app.runtime, token: second }, 'ask', {
    sender: 'Second',
    question,
    idempotency_key: 'revoked',
  });
  const shared = await send(app, 'notify', {
    sender: 'Worker',
    text: 'Today in Mainz.',
    shared_topic: 'location',
    priority: 'silent',
  });
  const remoteFolder = app.runtime.store.create(app.options.root);
  const foreignId = parseId('task', identity.next('task'));
  app.runtime.store.putRecord({
    id: foreignId,
    conversationId: conversationId(remoteFolder.id),
    sessionId: remoteFolder.id,
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Other project',
      output: 'Other project result',
      finishedAt: clock.now(),
    },
  });
  const {
    conversation: { sessionId: b },
  } = await change(app.runtime, '', 'new');
  await client(app.runtime.url, cleanup);
  expect(await app.tool('foreign-result', 'status', statusArgs(foreignId))).toMatchObject({
    status: 'failed',
  });
  const selected = await app.tool('read-revoked', 'status', statusArgs(revoked.message.id));
  expect(selected).toMatchObject({ result: { available: true } });
  revokeToken(app.options, listTokens(app.options).find(({ sender }) => sender === 'second')!.id);
  app.user('Use release.');
  await until(() =>
    app.runtime.store.conversations.history(b).some(({ text }) => text === 'Use release.'),
  );
  expect(
    await app.tool(
      'revoked-answer',
      'answer',
      answerArgs(revoked.message.id, { text: 'Use release.' }),
    ),
  ).toMatchObject({ status: 'failed', result: { error: 'Inbox question is no longer available' } });
  expect(app.runtime.store.record(revoked.message.id)?.state).toBe('queued');

  await send(app, 'cancel', { message_id: fresh.message.id });
  await send(app, 'cancel', { message_id: shared.message.id });
  expect(
    await app.tool('withdrawn-question', 'status', statusArgs(fresh.message.id)),
  ).toMatchObject({ status: 'failed' });
  const readNotice = statusArgs(shared.message.id);
  expect(await app.tool('withdrawn-history', 'status', readNotice)).toMatchObject({
    result: { available: true, validity: 'withdrawn' },
  });

  const deleted = await fetch(new URL(`v1/conversations/${conversationId(a)}`, app.runtime.url), {
    method: 'DELETE',
    headers: { 'Idempotency-Key': 'delete-origin' },
  });
  expect(deleted.status).toBe(200);
  expect(await app.tool('deleted-notice', 'status', readNotice)).toMatchObject({
    status: 'failed',
  });
  expect(app.runtime.store.conversations.selected(app.options.cwd)).toBe(b);
});

test('a typed request discovers untagged inbox notices without storing the tool quote in its transcript', async () => {
  const turns: ModelTurn[] = [];
  const app = setup('gpt-live', {
    turn(input) {
      turns.push(structuredClone(input));
      if (input.exchanges.length) {
        return Promise.resolve({ text: 'Plan an outing in Mainz.', toolCalls: [], finish: 'stop' });
      }
      return Promise.resolve({
        text: '',
        finish: 'tools',
        toolCalls: [
          {
            id: 'notice-for-plan',
            name: 'status',
            input: statusArgs(null, { view: 'notices' }),
          },
        ],
      });
    },
  });
  const a = app.runtime.messages.ports.sessionId;
  pinned = a;
  const {
    conversation: { id, sessionId: b },
  } = await change(app.runtime, '', 'new');
  const source = { sender: 'Planner', priority: 'silent' };
  const shared = await send(app, 'notify', {
    ...source,
    text: 'I am in Mainz today.',
  });
  expect(turns).toHaveLength(0);
  const response = await fetch(new URL(`v1/conversations/${id}/messages`, app.runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-plan' },
    body: JSON.stringify({ text: 'Where could I go today?' }),
  });
  expect(response.status).toBe(200);
  await until(() =>
    app.runtime.store.conversations
      .history(b)
      .some(({ text }) => text === 'Plan an outing in Mainz.'),
  );
  expect(turns).toHaveLength(2);
  expect(turns[0]!.tools.map(({ name }) => name)).toContain('status');
  expect(turns[0]!.instructions).toContain('topic null');
  expect(turns[0]!.instructions).toContain(
    'do not use agent_submit, another session or your own search as a substitute',
  );
  const quote = turns[1]!.exchanges[0]!.results[0]!;
  expect(outcome(quote)).toMatchObject({
    result: {
      items: [
        {
          preview: shared.details.text,
          source: 'Planner',
          origin: { conversationId: conversationId(a) },
          validity: 'current',
        },
      ],
    },
  });
  expect(JSON.stringify(app.runtime.store.conversations.history(b))).not.toContain(
    shared.details.text,
  );
});

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} answers a planning question with the current untagged notice from an archived conversation`, async () => {
    const app = setup(adapter);
    const a = app.runtime.messages.ports.sessionId;
    pinned = a;
    const b = (await change(app.runtime, '', 'new')).conversation.sessionId;
    await fileAndArchive(app.runtime, a);
    const notice = { sender: 'Planner', priority: 'silent', key: 'city', expires_in: 3600 };
    await send(app, 'notify', { ...notice, text: 'Today in Bonn.' });
    const current = await send(app, 'notify', { ...notice, text: 'Today in Mainz.' });
    expect(app.frames()).toHaveLength(0);
    expect(app.summaryRequests()).toBe(0);
    const personal = new OperatorInbox(app.runtime.store, app.options.cwd, clock);
    personal.setRead(current.message.id, { readState: 'read', readRevision: 0 });
    const response = await fetch(new URL('/v1/inbox?kind=notice', app.runtime.url));
    expect(response.status).toBe(200);
    const list = (await response.json()) as {
      items: { id: string; validity: string; preview: string }[];
    };
    expect(list.items.find((i) => i.id === current.message.id)).toMatchObject({
      validity: 'current',
      preview: noticeText(),
    });
    function noticeText() {
      return 'Today in Mainz.';
    }
    await client(app.runtime.url, cleanup);
    expect(JSON.stringify(app.frames())).not.toContain('Mainz');
    expect(JSON.stringify(app.frames())).toContain('topic null');
    app.user('What would be a good plan for today?');
    const result = await app.tool(
      'context-for-plan',
      'status',
      statusArgs(null, { view: 'notices' }),
    );
    expect(app.runtime.store.conversations.selected(app.options.cwd)).toBe(b);
    expect(personal.detail(current.message.id, 0)?.item.readState).toBe('read');
    expect(JSON.stringify(result)).not.toContain('Bonn');
    expect(result).toMatchObject({
      result: {
        items: [
          {
            id: current.message.id,
            preview: noticeText(),
            origin: { conversationId: conversationId(a) },
            source: 'Planner',
            sourceRef: current.details.sourceRef,
            validity: 'current',
          },
        ],
      },
    });
  });
}

for (const channel of ['gpt-live', 'gemini-live', 'text'] as const) {
  test(`${channel} recalls exact earlier outcomes after an intervening call without replaying work`, async () => {
    const server = taskServer();
    const turns: ModelTurn[] = [];
    const script: { name: string; input: JsonValue }[] = [];
    let summary = '';
    const model: ModelProvider = {
      turn(input) {
        turns.push(structuredClone(input));
        const call = script[input.exchanges.length];
        if (!call) {
          const agent = outcome(input.exchanges.at(-2)!.results[0]!).result as { output: string };
          const remote = outcome(input.exchanges.at(-1)!.results[0]!).result as {
            result: { output: string };
          };
          const content = JSON.parse(remote.result.output) as { content: { text: string }[] };
          return Promise.resolve({
            text: `${agent.output} ${content.content[0]!.text}`,
            finish: 'stop',
            toolCalls: [],
          });
        }
        return Promise.resolve({
          text: '',
          finish: 'tools',
          toolCalls: [{ id: `recall-${input.exchanges.length}`, ...call }],
        });
      },
    };
    const app = setup(channel === 'gemini-live' ? channel : 'gpt-live', model, server.url);
    const { runtime } = app;
    const owner = runtime.messages.ports.sessionId;
    pinned = owner;
    const first = await client(runtime.url, cleanup);
    const submit = async (key: string) => {
      const accepted = outcome(
        await runtime.tools.invoke('agent_submit', {
          agent: 'worker',
          prompt: 'Check the build',
          idempotency_key: key,
        }),
      );
      const task = (accepted.result as { taskId: TaskId }).taskId;
      await until(() => runtime.store.record(task)?.state === 'running');
      return task;
    };
    const previous = await submit('previous-build');
    finishAgents(app, owner, previous, 'Earlier build had 3 failing tests.');
    const wanted = await submit('requested-build');
    await runtime.mcp.discover('sessions');
    const receipt = await app.tool('initial-question', 'mcp_call', {
      name: 'sessions__ask_session',
      arguments: JSON.stringify({ name: 'research', text: 'Which build?' }),
    });
    const callId = (receipt.result as { callId: string }).callId;
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    finishAgents(app, owner, wanted);
    server.set('completed');
    await until(
      () => runtime.store.remoteMcp.read(owner, callId)?.data.remoteTask?.state === 'completed',
    );
    // Many unrelated completions must not flood the context or hide the requested identifiers.
    for (let n = 0; n < 12; n++)
      runtime.store.putRecord({
        id: parseId('task', identity.next('task')),
        sessionId: owner,
        conversationId: conversationId(owner),
        state: 'completed',
        data: {
          agent: 'worker',
          title: `Unrelated work ${n}`,
          output: 'irrelevant '.repeat(4000),
          finishedAt: clock.now(),
        },
      });
    const pending = await send(app, 'ask', {
      sender: 'Worker',
      question,
      idempotency_key: 'still-open',
    });
    const personal = new OperatorInbox(runtime.store, app.options.cwd, clock);
    personal.setRead(wanted, {
      readState: 'read',
      readRevision: personal.detail(wanted, 0)!.item.readRevision!,
    });
    const preferences = personal.detail(wanted, 0)!.item;
    const second = await client(runtime.url, cleanup);
    second.ws.send(JSON.stringify({ type: 'finish' }));
    await second.closed;
    const start = app.frames().length;
    if (channel !== 'text') await client(runtime.url, cleanup);
    const startup = JSON.stringify(app.frames().slice(start));
    expect(startup).not.toContain(answer);
    expect(startup).not.toContain(remoteAnswer);
    if (channel !== 'text')
      expect(startup).toContain('empty recent window proves nothing about earlier work');
    expect(turns).toHaveLength(0);
    const read = async (name: string, input: JsonValue) => {
      script.push({ name, input });
      return channel === 'text'
        ? outcome(await runtime.tools.invoke(name, input))
        : app.tool(`read-${script.length}`, name, input);
    };
    if (channel !== 'text')
      app.user('What happened to the build check and the build question from the first call?');
    expect(await read('conversation_updates', overview)).toMatchObject({
      result: { results: { sinceCallEnd: {}, earlier: { completed: 15 } }, openQuestions: 1 },
    });
    const recent = await read('conversation_updates', { ...overview, view: 'results' });
    expect(recent).toMatchObject({
      result: { items: [], history: { count: 15, view: 'history', offset: 0, id: null } },
    });
    let offset: number | null = 0;
    const references: { taskId?: string; callId?: string; title: string; period: string }[] = [];
    while (offset !== null) {
      const saved = await read('conversation_updates', { ...overview, view: 'history', offset });
      const page = saved.result as { items: typeof references; nextOffset: number | null };
      expect(page.items.length).toBeLessThanOrEqual(5);
      expect(JSON.stringify(saved).length).toBeLessThan(4000);
      references.push(...page.items);
      offset = page.nextOffset;
    }
    expect(
      references.filter(({ title }) => title === 'Check the build').map(({ taskId }) => taskId),
    ).toEqual([wanted, previous]);
    expect(references.find((item) => item.callId === callId)).toMatchObject({
      period: 'earlier',
      title: 'ask_session',
    });
    const agent = await read('status', statusArgs(wanted));
    expect(agent).toMatchObject({ result: { taskId: wanted, state: 'completed', output: answer } });
    const remote = await read('status', statusArgs(callId));
    const result = remote.result as { task: { callId: string }; result: { output: string } };
    expect(result.task.callId).toBe(callId);
    expect(JSON.parse(result.result.output)).toMatchObject({ content: [{ text: remoteAnswer }] });
    summary = `${(agent.result as { output: string }).output} ${remoteAnswer}`;
    if (channel === 'text') {
      const response = await fetch(
        new URL(`v1/conversations/${conversationId(owner)}/messages`, runtime.url),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'recall' },
          body: JSON.stringify({
            text: 'What happened to the build check and the build question from the first call?',
          }),
        },
      );
      expect(response.status).toBe(200);
      await until(() =>
        runtime.store.conversations.history(owner).some(({ text }) => text === summary),
      );
      expect(turns).toHaveLength(script.length + 1);
      expect(turns[0]!.instructions).toContain(
        'empty recent window proves nothing about earlier work',
      );
      expect(turns.at(-1)!.exchanges.at(-1)!.results.map(outcome)).toMatchObject([
        { result: { task: { callId, state: 'completed' } } },
      ]);
    } else {
      app.playRecap(summary);
      await until(() =>
        runtime.store.conversations.history(owner).some(({ text }) => text === summary),
      );
    }
    // The ended attempt is not repeated, whether the provider accepted it or not.
    expect(['queued', 'accepted']).toContain(runtime.store.record(pending.message.id)?.state ?? '');
    expect(runtime.store.deliveryAttempts(owner, pending.message.id)).toHaveLength(1);
    expect(runtime.messages.get(pending.message.id).details.answer).toBeUndefined();
    expect(personal.detail(wanted, 0)!.item).toMatchObject({
      id: wanted,
      readState: preferences.readState,
      readRevision: preferences.readRevision,
      origin: { conversationId: conversationId(owner) },
    });
    expect(runtime.store.conversations.selected(app.options.cwd)).toBe(owner);
    expect(app.agents.reduce((total, backend) => total + backend.submissions, 0)).toBe(2);
    expect(server.calls).toHaveLength(1);
    expect(app.summaryRequests()).toBe(0);
  }, 10000);
}

test.each(['gemini-live-1', 'gemini-4-live'])(
  '%s restores a silent update in a fresh session instead of resuming past it',
  async (model) => {
    const app = setup('gemini-live', undefined, undefined, true, model);
    await client(app.runtime.url, cleanup);
    const session = app.runtime.store.events(0)[0]!.sessionId;
    // Recent speech, so the call may recover, followed by the end of the model turn.
    app.user('Hello');
    app.emit({ serverContent: { turnComplete: true } });
    app.emit({ sessionResumptionUpdate: { resumable: true, newHandle: 'before-the-text' } });
    const before = app.frames().length;
    const created = await fetch(new URL('v1/artifacts', app.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${app.token}` },
      body: JSON.stringify({
        conversation_id: conversationId(session),
        title: 'Plan',
        text: 'The workshop moved to the north room.',
      }),
    });
    expect(created.ok).toBe(true);
    // The wording reaches the model silently, after the handle.
    await until(() => JSON.stringify(app.frames().slice(before)).includes('north room'));
    const handover = app.frames().length;
    // Too little time left to wait for another handle.
    app.emit({ goAway: { timeLeft: '1s' } });
    await until(() =>
      app
        .frames()
        .slice(handover)
        .some((frame) => 'clientContent' in frame),
    );
    const fresh = app.frames().slice(handover);
    expect(fresh[0]).toMatchObject({ setup: { sessionResumption: {} } });
    expect(JSON.stringify(fresh[0])).not.toContain('before-the-text');
    expect(JSON.stringify(fresh)).toContain('north room');
  },
  15000,
);
