import { afterEach, expect, spyOn, test } from 'bun:test';
import { FakeAgent } from '@ovh/agents';
import { conversationId } from '@ovh/core';
import type {
  AgentEvent,
  AgentSubmission,
  Conversation,
  ConversationSelection,
  ConversationView,
  ExternalEnvelope,
  JsonValue,
  MessageView,
  SessionId,
  TaskId,
} from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { clock } from '../../packages/server/src/platform/runtime';
import { grantFixtureMessages } from '../fixtures/message-access';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, outcome, workspace } from './mcp-helpers';

afterEach(() => {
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

function setup(adapter: 'gpt-live' | 'gemini-live') {
  const google = adapter === 'gemini-live';
  const model = google
    ? 'model="gemini-4-live"'
    : 'model="test"\nvoice="nuri"\nresponsesModel="test"';
  const options = workspace(`[profile]
prompt="Help the caller with stored conversation updates."
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
transport="websocket"
${model}
[profile.agents.worker]
backend="return-test"
[profile.summary]
adapter="responses"
debounceSeconds=1`);
  const token = createToken(options, 'worker');
  const gpt = provider();
  const gemini = geminiPeer();
  const agents: FinishingAgent[] = [];
  let summaryRequests = 0;
  const launch = () => {
    const runtime = start(options, {
      liveSockets: google ? gemini.factory : gpt.factory,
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
    user(text: string) {
      if (google) gemini.emit({ serverContent: { inputTranscription: { text } } });
      else gpt.receive({ type: 'session.input_transcript.delta', delta: text });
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

async function send(
  app: { runtime: Runtime; token: string },
  kind: 'notify' | 'ask' | 'get' | 'cancel',
  value: object,
  status = 200,
) {
  const response = await fetch(new URL(`v1/messages/${kind}`, app.runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${app.token}` },
    body: JSON.stringify(value),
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

function finishAgents(app: ReturnType<typeof setup>, a: SessionId, taskId: TaskId) {
  const state = app.runtime.store.record(taskId)!;
  const { agentId, backendGen, taskGeneration } = state.data as {
    agentId: AgentEvent['agentId'];
    backendGen: number;
    taskGeneration?: number;
  };
  app.agents[0]!.listener!({
    type: 'completed',
    agentId,
    backendGen,
    taskId,
    ...(taskGeneration ? { taskGeneration } : {}),
    output: answer,
  });
  expect(app.runtime.store.record(taskId)).toMatchObject({
    sessionId: a,
    state: 'completed',
    data: { output: answer },
  });
}

async function buildAbsence(app: ReturnType<typeof setup>, a: SessionId, taskId: TaskId) {
  const target = { task_id: taskId, conversation_id: conversationId(a), sender: 'Worker' };
  const notices = { ...target, priority: 'pause' };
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
  const current = { ...target, question, idempotency_key: 'current' };
  const fresh = await send(app, 'ask', current);
  finishAgents(app, a, taskId);
  await send(app, 'notify', { ...notices, text: 'Late progress', idempotency_key: 'late' }, 409);
  expect((await send(app, 'ask', current)).message.id).toBe(fresh.message.id);
  return { outdated, fresh };
}

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} reads only the stored outcomes and answer targets in the returned conversation`, async () => {
    const app = setup(adapter);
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
    for (const hidden of ['Old progress', answer, question, 'Did the window close?'])
      expect(startup).not.toContain(hidden);
    expect(app.summaryRequests()).toBe(0);
    expect(runtime.store.deliveryAttempts(a, fresh.message.id)).toEqual([]);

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
        items: [{ id: fresh.message.id, taskId, answerTool: 'ask_answer', preview: question }],
        nextOffset: null,
      },
    });
    expect(
      await app.tool('notices', 'conversation_updates', { ...overview, view: 'notices' }),
    ).toMatchObject({ result: { items: [], nextOffset: null } });
    expect(
      await app.tool('report', 'agent_result', {
        task_id: taskId,
        offset: 0,
        length: 2000,
        view: null,
      }),
    ).toMatchObject({ result: { output: answer, state: 'completed' } });

    const recap = 'The tests finished, and one question is still open.';
    const chunks = runtime.store.eventCount(a, 'playback.received');
    app.playRecap(recap);
    await until(() => runtime.store.eventCount(a, 'playback.received') === chunks + 1);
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
    ).toMatchObject({ result: { text: question, id: fresh.message.id, answerTool: 'ask_answer' } });
    const reply = { msg_id: fresh.message.id, answer: 'Use main.' };
    expect(await app.tool('answer', 'ask_answer', reply)).toMatchObject({
      result: { requestId: fresh.details.requestId, text: reply.answer },
    });
    expect(
      await send({ runtime, token: app.token }, 'get', { message_id: fresh.message.id }),
    ).toMatchObject({
      message: { state: 'answered' },
      details: { answer: { text: reply.answer } },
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
    expect(runtime.store.conversations.get(app.options.cwd, conversationId(a)).archived).toBe(true);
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
    expect(
      await app.tool('early-report', 'agent_result', {
        task_id: early,
        offset: 0,
        length: 2000,
        view: null,
      }),
    ).toMatchObject({ result: { state: 'completed', output: answer } });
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
      const second = createToken(app.options, 'independent');
      for (const token of [app.token, second]) grantFixtureMessages(app.options, token, session);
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
        result: { items: [{ id: questionView.message.id, answerTool: 'ask_answer' }] },
      });
      expect(
        await app.tool('completed-task', 'agent_result', {
          task_id: taskId,
          offset: 0,
          length: 2000,
          view: null,
        }),
      ).toMatchObject({ result: { output: answer, state: 'completed' } });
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
