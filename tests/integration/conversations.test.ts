import { answerOffers } from '../fixtures/voice-offer';
import { statusArgs, answerArgs } from '../fixtures/tool-args';
import { createToken } from '@ovh/server';
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { FakeLive } from '@ovh/live';
import { FakeAgent } from '@ovh/agents';
import { conversationId, messageScope } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { rpc } from './mcp-helper';
import type {
  Artifact,
  FileUploadTicket,
  AgentEvent,
  AgentStatus,
  AgentSubmission,
  CallStatus,
  ConversationSelection,
  ConversationView,
  ExternalEnvelope,
  LiveConnect,
  LiveEvent,
  MessageView,
  SessionId,
  Snapshot,
  TaskId,
} from '@ovh/core/contracts';
import type { AgentBackendFactory } from '../../packages/server/src/bootstrap/agent-backends';

class ObservableLive extends FakeLive {
  readonly inputs: LiveConnect[] = [];
  readonly observers = new Set<(event: LiveEvent) => void>();
  override connect(input: LiveConnect): void {
    this.inputs.push(input);
    super.connect(input);
  }
  override subscribe(listener: (event: LiveEvent) => void): () => void {
    this.observers.add(listener);
    const off = super.subscribe(listener);
    return () => {
      off();
      this.observers.delete(listener);
    };
  }
  emit(event: LiveEvent): void {
    this.observers.forEach((listener) => listener(event));
  }
}
class ContinuingAgent extends FakeAgent {
  readonly submissions: AgentSubmission[] = [];
  observer: ((event: AgentEvent) => void) | undefined;
  closed = false;
  onClose?: () => void;
  completed = false;
  override submit(input: AgentSubmission) {
    this.submissions.push(input);
    return super.submit(input);
  }
  override subscribe(listener: (event: AgentEvent) => void): () => void {
    this.observer = listener;
    return () => {
      this.observer = undefined;
    };
  }
  override status(id: TaskId): AgentStatus {
    return this.completed ? 'completed' : super.status(id);
  }
  override close(): void {
    this.closed = true;
    this.onClose?.();
    super.close();
  }
}
function fixture(maxConcurrentTasks = 1) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-conversations-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.agent_jobs]
agents=["worker"]
[profile.agents.worker]
backend="continuing-test"
maxConcurrentTasks=${maxConcurrentTasks}
`,
  );
  const lives = new Map<SessionId, ObservableLive>();
  const agents: ContinuingAgent[] = [];
  const factory: AgentBackendFactory = ({ id }) => {
    const backend = new ContinuingAgent(id);
    agents.push(backend);
    return { backend, connect: () => Promise.resolve() };
  };
  const ports = {
    live: (id: SessionId) => {
      const live = new ObservableLive();
      lives.set(id, live);
      return live;
    },
    agents: { backends: new Map([['continuing-test', factory]]) },
  };
  let runtime = start({ cwd, home, port: 0 }, ports);
  const request = (path: string, method = 'GET', key = path) =>
    fetch(new URL(path, runtime.url), { method, headers: { 'Idempotency-Key': key } });
  return {
    cwd,
    lives,
    agents,
    request,
    get runtime() {
      return runtime;
    },
    restart(folder = cwd, stateHome = home) {
      runtime.close();
      runtime = start({ cwd: folder, home: stateHome, port: 0 }, ports);
    },
    close() {
      runtime.close();
      rmSync(cwd, { force: true, recursive: true });
    },
  };
}
function call(url: string, selection?: ConversationSelection) {
  const messages: { type: string; reason?: string }[] = [];
  const socket = new WebSocket(
    new URL(selection?.audio.url ?? '/v1/audio', url.replace(/^http/, 'ws')),
    selection?.audio.protocol ?? 'ovh.audio.v1',
  );
  answerOffers(socket);
  const closed = new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
  const ready = new Promise<void>((resolve, reject) => {
    socket.onerror = () => reject(new Error('Audio socket failed'));
    socket.onopen = () =>
      socket.send(
        JSON.stringify(
          selection?.audio.hello ?? {
            type: 'hello',
            version: 1,
            newStart: true,
            capabilities: ['rtc'],
          },
        ),
      );
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const message = JSON.parse(event.data) as { type: string; reason?: string };
      messages.push(message);
      if (message.type === 'ready') resolve();
    };
  });
  return { socket, messages, closed, ready };
}

async function runningTask(store: ReturnType<typeof fixture>['runtime']['store'], id: TaskId) {
  const started = Promise.withResolvers<NonNullable<ReturnType<typeof store.record>>>();
  const check = () => {
    const task = store.record(id);
    if (task?.state === 'running') started.resolve(task);
  };
  const unsubscribe = store.subscribe(check);
  const timeout = setTimeout(() => started.reject(new Error('Agent did not start')), 3000);
  try {
    check();
    return await started.promise;
  } finally {
    clearTimeout(timeout);
    unsubscribe();
  }
}

test('ending a displayed call closes its provider and keeps accepted work in its conversation', async () => {
  const f = fixture();
  try {
    const audio = call(f.runtime.url);
    await audio.ready;
    const { call: displayed } = (await (await f.request('/v1/call')).json()) as CallStatus;
    const issued = await f.runtime.tools.invoke('agent_submit', {
      agent: 'worker',
      prompt: 'Check the delivery schedule',
      idempotency_key: 'work-after-call',
    });
    const { result } = JSON.parse(issued.text) as { result: { taskId: TaskId } };
    const accepted = await runningTask(f.runtime.store, result.taskId);
    const backend = f.agents[0]!;
    const provider = f.lives.get(accepted.sessionId)!;
    const generation = provider.inputs.at(-1)!.providerGen;
    expect(provider.accepts(generation)).toBe(true);
    expect(backend.status(result.taskId)).toBe('accepted');

    const response = await f.request(`/v1/call/${displayed!.id}/end`, 'POST');
    expect(await response.json()).toEqual({ ended: true });
    await audio.closed;
    expect(provider.accepts(generation)).toBe(false);
    expect(f.runtime.store.record(result.taskId)?.state).toBe(accepted.state);
    await f.request('/v1/conversations', 'POST', 'open-another');
    expect(backend.closed).toBe(false);
    expect(backend.status(result.taskId)).toBe('accepted');

    const { agentId, backendGen, taskGeneration } = accepted.data as {
      agentId: AgentEvent['agentId'];
      backendGen: number;
      taskGeneration?: number;
    };
    backend.completed = true;
    backend.observer!({
      type: 'completed',
      agentId,
      backendGen,
      taskId: result.taskId,
      ...(taskGeneration ? { taskGeneration } : {}),
      output: 'The delivery schedule is confirmed.',
    });
    const resultIn = async (id: string) =>
      ((await (await f.request(`/v1/conversations/${id}`)).json()) as ConversationView).entries;
    const transcript = await resultIn(displayed!.conversationId);
    expect(transcript.filter((entry) => entry.toolEvent?.kind === 'agent_result')).toMatchObject([
      { taskId: result.taskId, text: 'The delivery schedule is confirmed.' },
    ]);
    const selected = (await (await f.request('/v1/session')).json()) as Snapshot;
    expect(await resultIn(conversationId(selected.session.id))).toEqual([]);
  } finally {
    f.close();
  }
});

test('REST selection and audio restore early decisions and typed history after hangup and restart, fresh and deleted conversations have no old context', async () => {
  const f = fixture();
  try {
    const initial = (await (await f.request('/v1/session')).json()) as Snapshot;
    const id = initial.session.id,
      conv = conversationId(id);
    const c = call(f.runtime.url);
    await c.ready;
    const live = f.lives.get(id)!;
    live.emit({
      type: 'transcript',
      providerGen: f.runtime.store.snapshot(id).session.providerGen,
      role: 'user',
      text: 'Use PostgreSQL for the ledger.',
    });
    live.emit({
      type: 'transcript',
      providerGen: f.runtime.store.snapshot(id).session.providerGen,
      role: 'assistant',
      text: 'I will retain the decision.',
    });
    f.runtime.store.transcript(id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'Typed decision: Ada owns the migration.',
    });
    const through = f.runtime.store.conversation.pending(id).at(-1)!.sequence;
    f.runtime.store.conversation.save(id, through, {
      conversation: 'Ledger planning',
      important: 'Use PostgreSQL. Ada owns the migration.',
    });
    for (let n = 0; n < 70; n++)
      f.runtime.store.transcript(id, {
        role: n % 2 ? 'assistant' : 'user',
        origin: 'typed',
        hearing: n % 2 ? 'uncertain' : 'received',
        text: `Later topic ${n}`,
      });
    c.socket.send(JSON.stringify({ type: 'finish' }));
    await c.closed;
    const fresh = (await (
      await f.request('/v1/conversations', 'POST', 'fresh')
    ).json()) as ConversationSelection;
    expect(f.agents[0]!.closed).toBe(true);
    const empty = call(f.runtime.url, fresh);
    await empty.ready;
    expect(f.lives.get(fresh.snapshot.session.id)!.inputs.at(-1)!.history).toEqual([]);
    const selected = (await (
      await f.request(`/v1/conversations/${conv}/resume`, 'POST', 'resume')
    ).json()) as ConversationSelection;
    await empty.closed;
    expect(empty.messages.some((m) => m.reason === 'conversation_changed')).toBe(true);
    const resumed = call(f.runtime.url, selected);
    await resumed.ready;
    const input = f.lives.get(id)!.inputs.at(-1)!;
    const material = JSON.stringify(input);
    expect(material).toContain('Use PostgreSQL');
    expect(material).toContain('Ada owns the migration');
    expect(material).toContain('Later topic 69');
    resumed.socket.send(JSON.stringify({ type: 'finish' }));
    await resumed.closed;
    f.restart();
    expect(((await (await f.request('/v1/session')).json()) as Snapshot).session.id).toBe(id);
    const again = call(f.runtime.url);
    await again.ready;
    expect(JSON.stringify(f.lives.get(id)!.inputs.at(-1))).toContain('Ada owns the migration');
    const removed = await f.request(`/v1/conversations/${conv}`, 'DELETE', 'delete');
    expect(removed.status).toBe(200);
    await again.closed;
    expect((await f.request(`/v1/conversations/${conv}`)).status).toBe(404);
    expect((await f.request(`/v1/conversations/${conv}/resume`, 'POST', 'resume')).status).toBe(
      404,
    );
    f.restart();
    const last = call(f.runtime.url);
    await last.ready;
    expect(JSON.stringify(f.runtime.live)).not.toContain('Ada owns the migration');
    expect((f.runtime.live as ObservableLive).inputs.at(-1)!.history).toEqual([]);
    last.socket.send(JSON.stringify({ type: 'finish' }));
    await last.closed;
  } finally {
    f.close();
  }
});

test('listing conversations after deleting the stored selection returns the remaining ones with a valid selection', async () => {
  const f = fixture();
  try {
    const { store } = f.runtime;
    const kept = ((await (await f.request('/v1/session')).json()) as Snapshot).session.id;
    // A conversation created outside the runtime selection becomes the stored selection.
    const stored = store.create(f.cwd).id;
    expect(store.conversations.selected(f.cwd)).toBe(stored);
    const removed = await f.request(`/v1/conversations/${conversationId(stored)}`, 'DELETE', 'del');
    expect(removed.status).toBe(200);
    const list = await f.request('/v1/conversations');
    expect(list.status).toBe(200);
    const page = (await list.json()) as { conversations: { id: string }[]; selectedId: string };
    expect(page.conversations.map((c) => c.id)).toEqual([conversationId(kept)]);
    expect(page.selectedId).toBe(conversationId(kept));
    expect(store.conversations.selected(f.cwd)).toBe(kept);
  } finally {
    f.close();
  }
});
test('voice contribution IDs survive recording and drive the saved conversation title', async () => {
  const f = fixture();
  try {
    const snapshot = (await (await f.request('/v1/session')).json()) as Snapshot;
    const id = snapshot.session.id;
    const c = call(f.runtime.url);
    await c.ready;
    const live = f.lives.get(id)!;
    const providerGen = f.runtime.store.session(id).providerGen;
    live.emit({
      type: 'transcript',
      providerGen,
      role: 'user',
      inputId: 'greeting',
      text: 'Hi, grü',
    });
    live.emit({
      type: 'transcript',
      providerGen,
      role: 'assistant',
      responseId: 'reply',
      text: 'Hallo.',
    });
    live.emit({
      type: 'transcript',
      providerGen,
      role: 'user',
      inputId: 'greeting',
      text: 'ß dich.',
    });
    c.socket.send(JSON.stringify({ type: 'finish' }));
    await c.closed;
    f.restart();
    const history = (await (
      await f.request(`/v1/conversations/${conversationId(id)}`)
    ).json()) as ConversationView;
    expect(history.conversation.title).toBe('Hi, grüß dich.');
    expect(
      history.entries.map(({ inputId, responseId, text }) => [inputId ?? responseId, text]),
    ).toEqual([
      ['greeting', 'Hi, grü'],
      ['reply', 'Hallo.'],
      ['greeting', 'ß dich.'],
    ]);
  } finally {
    f.close();
  }
});

test('agent work and its result stay with the original conversation across voice switches and prevent deletion until completion', async () => {
  const f = fixture();
  try {
    const rejected = await fetch(new URL('/v1/requests/answer', f.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'req_' + '0'.repeat(26), outcome: 'declined' }),
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: 'Request is not open' });
    const unknownTask = await fetch(new URL('/v1/agents/events', f.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'unknown-task' },
      body: JSON.stringify({
        type: 'completed',
        taskId: 'task_' + '0'.repeat(26),
        agentId: 'agt_' + '0'.repeat(26),
        backendGen: 1,
        output: 'Unknown result',
      }),
    });
    expect(unknownTask.status).toBe(404);
    expect(await unknownTask.json()).toMatchObject({ error: 'Task not found' });
    const initial = (await (await f.request('/v1/session')).json()) as Snapshot;
    const id = initial.session.id,
      conv = conversationId(id);
    const first = call(f.runtime.url);
    await first.ready;
    const acceptance = JSON.parse(
      (
        await f.runtime.tools.invoke('agent_submit', {
          agent: 'worker',
          prompt: 'Run the migration check',
          idempotency_key: 'work',
        })
      ).text,
    ) as { result: { taskId: TaskId } };
    const task = f.runtime.store.record(acceptance.result.taskId)!;
    const backend = f.agents[0]!;
    const fresh = (await (
      await f.request('/v1/conversations', 'POST', 'fresh')
    ).json()) as ConversationSelection;
    await first.closed;
    expect(backend.closed).toBe(false);
    const conflict = await f.request(`/v1/conversations/${conv}`, 'DELETE', 'delete');
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ tasks: [{ id: task.id }] });
    const data = f.runtime.store.record(task.id)!.data as {
      agentId: AgentEvent['agentId'];
      backendGen: number;
      taskGeneration?: number;
    };
    backend.completed = true;
    backend.observer!({
      type: 'completed',
      agentId: data.agentId,
      backendGen: data.backendGen,
      taskId: acceptance.result.taskId,
      ...(data.taskGeneration ? { taskGeneration: data.taskGeneration } : {}),
      output: 'Migration check passed. Keep PostgreSQL.',
    });
    const original = (await (
      await f.request(`/v1/conversations/${conv}`)
    ).json()) as ConversationView;
    expect(backend.closed).toBe(true);
    expect(original.entries).toMatchObject([
      {
        role: 'agent',
        origin: 'agent',
        taskId: task.id,
        toolEvent: { kind: 'agent_call', state: 'running', title: 'Run the migration check' },
      },
      {
        role: 'agent',
        origin: 'agent',
        taskId: task.id,
        text: 'Migration check passed. Keep PostgreSQL.',
        toolEvent: { kind: 'agent_result', state: 'completed' },
      },
    ]);
    expect(
      (
        (await (
          await f.request(`/v1/conversations/${fresh.conversation.id}`)
        ).json()) as ConversationView
      ).entries,
    ).toEqual([]);
    const selected = (await (
      await f.request(`/v1/conversations/${conv}/resume`, 'POST', 'return')
    ).json()) as ConversationSelection;
    const resumed = call(f.runtime.url, selected);
    await resumed.ready;
    const input = f.lives.get(id)!.inputs.at(-1)!;
    expect(JSON.stringify(input)).not.toContain('Migration check passed');
    const lookup = await f.runtime.tools.invoke('status', statusArgs(acceptance.result.taskId));
    expect(JSON.parse(lookup.text)).toMatchObject({
      status: 'succeeded',
      result: { output: 'Migration check passed. Keep PostgreSQL.' },
    });
    expect((await f.request(`/v1/conversations/${conv}`, 'DELETE', 'delete')).status).toBe(200);
    await resumed.closed;
    expect(backend.closed).toBe(true);
  } finally {
    f.close();
  }
});

test('messages and task status keep their principal and owner across selection, retries and deferred voice delivery', async () => {
  const f = fixture();
  const { rpc } = await import('./mcp-helper');
  const worker = createToken({ cwd: f.cwd, home: join(f.cwd, 'home') }, 'worker');
  const observer = createToken({ cwd: f.cwd, home: join(f.cwd, 'home') }, 'observer');
  const post = (path: string, value: unknown, token = worker) =>
    fetch(new URL(path, f.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(value),
    });
  const read = async (response: Response) =>
    (await response.json()) as import('@ovh/core/contracts').MessageView;
  try {
    const id = ((await (await f.request('/v1/session')).json()) as Snapshot).session.id;
    const accepted = JSON.parse(
      (
        await f.runtime.tools.invoke('agent_submit', {
          agent: 'worker',
          prompt: 'Continue after selection',
          idempotency_key: 'task-a',
        })
      ).text,
    ) as { result: { taskId: TaskId } };
    const notice = {
      text: 'Notice for A',
      sender: 'display',
      priority: 'pause',
      idempotency_key: 'notice-a',
    };
    const ask = { question: 'Question for A?', sender: 'display', idempotency_key: 'ask-a' };
    const originalNotice = await read(await post('/v1/messages/notify', notice));
    const originalAsk = await read(await post('/v1/messages/ask', ask));
    const fresh = (await (
      await f.request('/v1/conversations', 'POST', 'b')
    ).json()) as ConversationSelection;
    const callB = call(f.runtime.url, fresh);
    await callB.ready;
    const presence = (token: string, query = '') =>
      fetch(new URL('/v1/voice/status' + query, f.runtime.url), {
        headers: { Authorization: `Bearer ${token}` },
      }).then((response) => response.json());
    expect(await presence(worker)).toEqual({ active: false, state: 'inactive' });
    expect(await presence(observer)).toMatchObject({ active: true, state: 'ready' });
    expect(await presence(worker, `?conversation_id=${fresh.conversation.id}`)).toMatchObject({
      active: true,
      state: 'ready',
    });
    expect(
      (
        await rpc(
          f.runtime.url,
          'tools/call',
          {
            name: 'voice_status',
            arguments: { task_id: accepted.result.taskId },
          },
          false,
          { Authorization: `Bearer ${worker}` },
        )
      ).result['structuredContent'],
    ).toEqual({
      active: false,
      state: 'inactive',
    });
    const guarded = await post('/v1/messages/notify', {
      ...notice,
      idempotency_key: 'guarded-a',
      task_id: accepted.result.taskId,
      only_if_active: true,
    });
    expect(guarded.status).toBe(409);
    expect(await guarded.json()).toMatchObject({ code: 'voice_inactive' });
    expect(
      (await read(await post('/v1/messages/get', { message_id: originalNotice.message.id })))
        .message.id,
    ).toBe(originalNotice.message.id);
    expect((await read(await post('/v1/messages/notify', notice))).message.id).toBe(
      originalNotice.message.id,
    );
    expect(
      (await read(await post('/v1/messages/ask', { ...ask, wait_seconds: 0 }))).message.id,
    ).toBe(originalAsk.message.id);
    expect((await post('/v1/messages/notify', { ...notice, text: 'Changed' })).status).toBe(409);
    expect(
      (await post('/v1/messages/get', { message_id: originalNotice.message.id }, observer)).status,
    ).toBe(400);
    const later = await read(
      await post('/v1/messages/notify', {
        ...notice,
        text: 'Later A notice',
        idempotency_key: 'later',
      }),
    );
    expect(later.message.sessionId).toBe(id);
    const mcpAsk = await rpc(
      f.runtime.url,
      'tools/call',
      {
        name: 'ask',
        arguments: {
          question: 'MCP question for A?',
          idempotency_key: 'mcp-ask',
          task_id: accepted.result.taskId,
        },
      },
      false,
      { Authorization: `Bearer ${worker}` },
    );
    const mcpView = mcpAsk.result['structuredContent'] as import('@ovh/core/contracts').MessageView;
    expect(mcpView).toMatchObject({
      message: { sessionId: id },
      details: { taskId: accepted.result.taskId },
    });
    const mcpGet = await rpc(
      f.runtime.url,
      'tools/call',
      { name: 'messages/get', arguments: { message_id: originalNotice.message.id } },
      false,
      { Authorization: `Bearer ${worker}` },
    );
    expect(mcpGet.result['structuredContent']).toMatchObject({
      message: { id: originalNotice.message.id, sessionId: id },
    });
    const cancellable = await rpc(
      f.runtime.url,
      'tools/call',
      {
        name: 'ask',
        arguments: { question: 'Cancel this A question', idempotency_key: 'cancel-ask' },
      },
      false,
      { Authorization: `Bearer ${worker}` },
    );
    const cancelView = cancellable.result[
      'structuredContent'
    ] as import('@ovh/core/contracts').MessageView;
    await rpc(
      f.runtime.url,
      'tools/call',
      { name: 'messages/cancel', arguments: { message_id: cancelView.message.id } },
      false,
      { Authorization: `Bearer ${worker}` },
    );
    expect(
      (await read(await post('/v1/messages/get', { message_id: cancelView.message.id }))).message
        .state,
    ).toBe('withdrawn');
    const status = await rpc(
      f.runtime.url,
      'tools/call',
      { name: 'agent_status', arguments: { task_id: accepted.result.taskId } },
      false,
      { Authorization: `Bearer ${worker}` },
    );
    expect(status.result['structuredContent']).toMatchObject({ taskId: accepted.result.taskId });
    expect(JSON.stringify(f.lives.get(fresh.snapshot.session.id)!.received)).not.toContain('for A');
    expect(
      f.runtime.store.conversations.history(id).filter((entry) => entry.messageId),
    ).toHaveLength(5);
    expect(f.runtime.store.conversations.history(fresh.snapshot.session.id)).toEqual([]);
    const other = await read(await post('/v1/messages/notify', notice, observer));
    expect(other.message.sessionId).toBe(fresh.snapshot.session.id);
    const selected = (await (
      await f.request(`/v1/conversations/${conversationId(id)}/resume`, 'POST', 'a')
    ).json()) as ConversationSelection;
    await callB.closed;
    const callA = call(f.runtime.url, selected);
    await callA.ready;
    const liveA = f.lives.get(id)!;
    const startup = liveA.inputs.at(-1)!;
    const brief = startup.stateBrief;
    if (!brief || typeof brief === 'string') throw new Error('Expected an external state brief');
    const state = JSON.parse(brief.text) as {
      requests: { id: string; kind: string }[];
      messages: { id: string; state: string }[];
    };
    expect(
      state.requests.some(({ id, kind }) => id === mcpView.details.requestId && kind === 'input'),
    ).toBe(true);
    expect(
      state.messages.some(({ id, state }) => id === mcpView.message.id && state === 'queued'),
    ).toBe(true);
    expect(JSON.stringify(startup)).not.toContain('MCP question for A?');
    // Delivery of the question can start while the call announces ready.
    const deadline = Date.now() + 3000;
    while (
      !liveA.received.some((input) => input.text.includes(mcpView.message.id)) &&
      Date.now() < deadline
    )
      await Bun.sleep(10);
    const spoken: ExternalEnvelope[] = liveA.received;
    await Bun.sleep(750);
    const quotes = spoken.filter((input) => input.text.includes('MCP question for A?'));
    expect(quotes).toHaveLength(1);
    expect(JSON.parse(quotes[0]!.text)).toMatchObject({
      messageId: mcpView.message.id,
      taskId: accepted.result.taskId,
    });
    expect(JSON.stringify(f.lives.get(fresh.snapshot.session.id)!.received)).not.toContain(
      'MCP question for A?',
    );
    callA.socket.send(JSON.stringify({ type: 'finish' }));
    await callA.closed;
    expect(
      f.runtime.store.records(id).filter((record) => record.id.startsWith('msg_')),
    ).toHaveLength(5);
    await f.request(`/v1/conversations/${fresh.conversation.id}/resume`, 'POST', 'back-b');
    const backend = f.agents[0]!;
    const task = f.runtime.store.record(accepted.result.taskId)!;
    const data = task.data as { agentId: AgentEvent['agentId']; backendGen: number };
    backend.completed = true;
    backend.observer!({
      type: 'completed',
      taskId: accepted.result.taskId,
      agentId: data.agentId,
      backendGen: data.backendGen,
      output: 'Done',
    });
    await Promise.resolve();
    expect(backend.closed).toBe(false);
    const held = await read(
      await post('/v1/messages/notify', {
        ...notice,
        idempotency_key: 'held-by-open-question',
        text: 'Still for A',
      }),
    );
    expect(held.message.sessionId).toBe(id);
    await f.runtime.messages.answer(originalAsk.message.id, 'Confirmed');
    for (const question of [mcpView]) {
      const answer = await fetch(new URL('/v1/requests/answer', f.runtime.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: question.details.requestId,
          outcome: 'answered',
          text: 'Confirmed',
        }),
      });
      expect(answer.status).toBe(200);
    }
    expect(backend.closed).toBe(true);
    f.restart();
    expect(
      (await read(await post('/v1/messages/get', { message_id: originalNotice.message.id })))
        .message.sessionId,
    ).toBe(id);
    expect((await read(await post('/v1/messages/notify', notice))).message.id).toBe(
      originalNotice.message.id,
    );
  } finally {
    f.close();
  }
});

test('a text or file without a conversation goes where a notice of the same sender would', async () => {
  const f = fixture(2);
  const options = { cwd: f.cwd, home: join(f.cwd, 'home') };
  const worker = createToken(options, 'worker');
  const send = async <T>(path: string, body: unknown, token = worker) => {
    const response = await fetch(new URL(path, f.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const parsed = (await response.json()) as T;
    return { status: response.status, body: parsed };
  };
  const text = (key: string) => ({ title: key, text: key, idempotency_key: key });
  const file = (key: string) => ({
    name: 'note.txt',
    media_type: 'text/plain',
    size: 4,
    sha256: 'a'.repeat(64),
    idempotency_key: key,
  });
  /** The conversation that gets a text and a file of this sender now. */
  const lands = async (key: string) => {
    const made = await send<Artifact>('/v1/artifacts', text(key));
    const ticket = await send<FileUploadTicket>('/v1/files', file(key));
    return [made.body.sessionId.replace('ses_', 'conv_'), ticket.body.conversation_id];
  };
  const submit = (key: string) =>
    f.runtime.tools.invoke('agent_submit', {
      agent: 'worker',
      prompt: key,
      idempotency_key: key,
    });
  try {
    const first = ((await (await f.request('/v1/session')).json()) as Snapshot).session.id;
    await submit('a');
    const b = (await (
      await f.request('/v1/conversations', 'POST', 'b')
    ).json()) as ConversationSelection;

    // A sender without a task reaches the selected conversation, the owner of one that task.
    const observer = createToken(options, 'observer');
    const other = await send<Artifact>('/v1/artifacts', text('other'), observer);
    expect(other.body.sessionId.replace('ses_', 'conv_')).toBe(b.conversation.id);
    const own = conversationId(first);
    expect(await lands('one')).toEqual([own, own]);

    await submit('b');
    const ambiguous = 'Target conversation is ambiguous; supply conversation_id';
    for (const [path, body] of [
      ['/v1/artifacts', text('two')],
      ['/v1/files', file('two')],
    ] as const) {
      const refused = await send<{ error: string }>(path, body);
      expect(refused).toEqual({ status: 409, body: { error: ambiguous } });
    }
    // A retry keeps its first destination, although the choice is ambiguous now.
    expect(await lands('one')).toEqual([own, own]);
    // The refused upload kept no key: the same one works once the conversation is named.
    const named = { ...file('two'), conversation_id: b.conversation.id };
    const ticket = await send<FileUploadTicket>('/v1/files', named);
    expect(ticket.body.conversation_id).toBe(b.conversation.id);
  } finally {
    f.close();
  }
});

test('a refused voice tool call names the field, not its value', async () => {
  const f = fixture();
  try {
    const call = await f.runtime.tools.invoke('agent_submit', {
      agent: 'worker',
      prompt: 'Look',
      idempotency_key: 'k',
      urgency: 'SECRET-CONTENT',
    });
    expect(call.text).toContain('Invalid tool arguments: unknown field');
    expect(call.text).toContain('urgency');
    expect(call.text).not.toContain('SECRET-CONTENT');
  } finally {
    f.close();
  }
});

test('an ambiguous sender must name its task or conversation instead of speaking into another conversation', async () => {
  const f = fixture();
  const worker = createToken({ cwd: f.cwd, home: join(f.cwd, 'home') }, 'worker');
  const send = (value: unknown, principalToken = worker) =>
    fetch(new URL('/v1/messages/notify', f.runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${principalToken}` },
      body: JSON.stringify(value),
    });
  try {
    const first = ((await (await f.request('/v1/session')).json()) as Snapshot).session.id;
    const submit = async (key: string) =>
      JSON.parse(
        (
          await f.runtime.tools.invoke('agent_submit', {
            agent: 'worker',
            prompt: key,
            idempotency_key: key,
          })
        ).text,
      ) as { result: { taskId: TaskId } };
    const a = await submit('a');
    const b = (await (
      await f.request('/v1/conversations', 'POST', 'b')
    ).json()) as ConversationSelection;
    await submit('b');
    const notice = {
      sender: 'worker',
      text: 'Bound update',
      priority: 'pause',
      idempotency_key: 'ambiguous',
    };
    expect((await send(notice)).status).toBe(409);
    const response = await send({ ...notice, task_id: a.result.taskId });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ message: { sessionId: first } });
    expect(
      (
        await send({
          ...notice,
          idempotency_key: 'mismatch',
          task_id: a.result.taskId,
          conversation_id: b.conversation.id,
        })
      ).status,
    ).toBe(409);
    expect(
      (await send({ ...notice, idempotency_key: 'missing', task_id: 'task_' + '0'.repeat(26) }))
        .status,
    ).toBe(400);
    for (const principalToken of [
      worker,
      createToken({ cwd: f.cwd, home: join(f.cwd, 'home') }, 'observer'),
    ]) {
      const missing = await fetch(new URL('/v1/messages/ask', f.runtime.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${principalToken}` },
        body: JSON.stringify({
          question: 'Unknown task?',
          sender: 'worker',
          idempotency_key: 'missing-ask',
          task_id: 'task_' + '0'.repeat(26),
        }),
      });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toEqual({ error: 'Record not found' });
    }
    const unauthorized = createToken({ cwd: f.cwd, home: join(f.cwd, 'home') }, 'observer');
    expect(
      (
        await send(
          { ...notice, idempotency_key: 'foreign-principal', task_id: a.result.taskId },
          unauthorized,
        )
      ).status,
    ).toBe(400);
    const explicit = await send({
      ...notice,
      idempotency_key: 'explicit',
      conversation_id: conversationId(first),
    });
    expect(await explicit.json()).toMatchObject({ message: { sessionId: first } });
  } finally {
    f.close();
  }
});

test('failed deletion keeps runtime and questions alive, committed deletion expires waiters before releasing resources', async () => {
  const f = fixture();
  const { Database } = await import('bun:sqlite');
  const db = new Database(join(f.cwd, 'home/state/runtime.sqlite'));
  try {
    const initial = ((await (await f.request('/v1/session')).json()) as Snapshot).session.id;
    const message = f.runtime.messages.ask({
      sender: 'test',
      question: 'Keep this open?',
      idempotency_key: 'delete-question',
    });
    const oldInputs = f.runtime.inputs;
    const waiting = f.runtime.messages.wait(message.message.id, 30);
    const active = call(f.runtime.url);
    await active.ready;
    db.exec(
      "CREATE TRIGGER reject_delete BEFORE DELETE ON sessions BEGIN SELECT RAISE(FAIL,'Injected delete failure'); END",
    );
    const failed = await f.request(
      `/v1/conversations/${conversationId(initial)}`,
      'DELETE',
      'delete',
    );
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: 'Internal server error' });
    await active.closed;
    expect(f.agents[0]!.closed).toBe(false);
    expect(f.runtime.store.record(message.details.requestId!)!.state).toBe('open');
    const scope = messageScope(f.runtime.store.session(initial).folder, 'ask', 'local');
    expect(f.runtime.store.idempotentResult(scope, 'delete-question')).toBe(message.message.id);
    expect(((await (await f.request('/v1/session')).json()) as Snapshot).session.id).toBe(initial);
    db.exec('DROP TRIGGER reject_delete');
    f.agents[0]!.onClose = () => {
      expect(f.runtime.store.record(message.message.id)).toBeUndefined();
    };
    const result = await f.request(
      `/v1/conversations/${conversationId(initial)}`,
      'DELETE',
      'delete',
    );
    expect(result.status).toBe(200);
    expect(await waiting).toMatchObject({
      message: { state: 'expired' },
      details: { answer: { outcome: 'timeout' } },
    });
    expect(f.agents[0]!.closed).toBe(true);
    expect(
      oldInputs.answer({
        requestId: message.details.requestId!,
        outcome: 'answered',
        text: 'Too late',
      }),
    ).rejects.toThrow('expired');
    expect(f.runtime.store.record(message.message.id)).toBeUndefined();
  } finally {
    db.close();
    f.close();
  }
});

for (const finishedConversations of [1, 2]) {
  test(`completed tasks in ${finishedConversations} conversations do not bind new messages away from the selected conversation`, async () => {
    const f = fixture();
    const worker = createToken({ cwd: f.cwd, home: join(f.cwd, 'home') }, 'worker');
    const submit = async (key: string) =>
      JSON.parse(
        (
          await f.runtime.tools.invoke('agent_submit', {
            agent: 'worker',
            prompt: key,
            idempotency_key: key,
          })
        ).text,
      ) as { result: { taskId: TaskId } };
    const complete = (taskId: TaskId, backend: ContinuingAgent) => {
      const data = f.runtime.store.record(taskId)!.data as {
        agentId: AgentEvent['agentId'];
        backendGen: number;
      };
      backend.completed = true;
      backend.observer!({
        type: 'completed',
        taskId,
        agentId: data.agentId,
        backendGen: data.backendGen,
        output: 'Finished',
      });
    };
    try {
      const first = await submit('a');
      const selected = (await (
        await f.request('/v1/conversations', 'POST', 'b')
      ).json()) as ConversationSelection;
      complete(first.result.taskId, f.agents[0]!);
      if (finishedConversations === 2) {
        const second = await submit('b');
        await f.request('/v1/session');
        complete(second.result.taskId, f.agents[1]!);
      }
      for (const kind of ['notify', 'ask']) {
        const payload =
          kind === 'notify'
            ? { text: 'New update', priority: 'pause' }
            : { question: 'New question?' };
        const response = await fetch(new URL('/v1/messages/' + kind, f.runtime.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${worker}` },
          body: JSON.stringify({ ...payload, sender: 'worker', idempotency_key: 'new-' + kind }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          message: { sessionId: selected.snapshot.session.id },
        });
      }
    } finally {
      f.close();
    }
  });
}

function externalRequests(f: ReturnType<typeof fixture>) {
  const options = { cwd: f.cwd, home: join(f.cwd, 'home') };
  const sender = 'Shared display name';
  const first = { Authorization: `Bearer ${createToken(options, sender, true)}` };
  const second = { Authorization: `Bearer ${createToken(options, sender, true)}` };
  return {
    sender,
    second,
    rest: (path: string, input: object, headers = first) =>
      fetch(new URL('/v1/' + path, f.runtime.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(input),
      }),
    mcp: (name: string, input: object) =>
      rpc(f.runtime.url, 'tools/call', { name, arguments: input }, false, first),
  };
}

const deletedRetry = 'Idempotency key belongs to deleted content';

function savedConversation(path: string) {
  using db = new Database(path, { readonly: true });
  return {
    integrity: db.query('PRAGMA integrity_check').get(),
    records: db
      .query("SELECT id, state, session_id FROM records WHERE kind IN ('task','msg') ORDER BY id")
      .all(),
    transcript: db
      .query<{ text: string | null }, []>(
        "SELECT json_extract(value,'$.text') AS text FROM transcript",
      )
      .all(),
  };
}

test('restoring a saved database keeps the question and does not resubmit either job', async () => {
  const f = fixture(2);
  const client = externalRequests(f);
  const submit = async (key: string) => {
    const response = await client.rest('agents/submit', {
      agent: 'worker',
      prompt: 'Check the schedule',
      idempotency_key: key,
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { taskId: TaskId }).taskId;
  };
  try {
    const done = await submit('completed-job');
    const completed = await runningTask(f.runtime.store, done);
    const backend = f.agents[0]!;
    backend.observer!({
      type: 'completed',
      taskId: done,
      agentId: backend.submissions[0]!.agentId,
      backendGen: backend.backendGen,
      output: 'The schedule is confirmed.',
    });
    expect(f.runtime.store.record(done)?.state).toBe('completed');
    const active = await submit('running-job');
    const { sessionId } = await runningTask(f.runtime.store, active);
    const asked = await client.rest('messages/ask', {
      sender: client.sender,
      task_id: active,
      question: 'Which folder?',
      idempotency_key: 'waiting-question',
    });
    expect(asked.status).toBe(200);
    const { message } = (await asked.json()) as MessageView;
    f.runtime.store.transcript(sessionId, {
      role: 'user',
      text: 'Keep my conversation',
      origin: 'typed',
      hearing: 'received',
    });

    const recorded = join(f.cwd, 'home');
    const restoreHome = join(f.cwd, 'restored');
    const restored = join(restoreHome, 'state/runtime.sqlite');
    mkdirSync(join(restoreHome, 'state'), { recursive: true });
    copyFileSync(join(recorded, 'config.toml'), join(restoreHome, 'config.toml'));
    // Capture the running job before shutdown can settle it as unknown.
    {
      using db = new Database(join(recorded, 'state/runtime.sqlite'), { readonly: true });
      db.query('VACUUM INTO ?').run(restored);
    }
    const before = savedConversation(restored);
    expect(before.integrity).toEqual({ integrity_check: 'ok' });
    expect(before.transcript.filter(({ text }) => text === 'Keep my conversation')).toHaveLength(1);
    expect(before.records).toContainEqual({ id: active, state: 'running', session_id: sessionId });
    expect(before.records).toContainEqual({
      id: done,
      state: 'completed',
      session_id: completed.sessionId,
    });
    expect(before.records).toContainEqual({
      id: message.id,
      state: 'queued',
      session_id: sessionId,
    });
    f.restart(f.cwd, restoreHome);
    expect(f.runtime.store.conversations.selected(f.cwd)).toBe(sessionId);
    expect(f.runtime.store.record(message.id)?.state).toBe('queued');
    expect(f.runtime.store.record(done)?.state).toBe('completed');
    expect(await submit('running-job')).toBe(active);
    expect(await submit('completed-job')).toBe(done);
    expect(f.agents.flatMap((agent) => agent.submissions.map(({ taskId }) => taskId))).toEqual([
      done,
      active,
    ]);
  } finally {
    f.close();
  }
});

for (const kind of ['ask', 'notify']) {
  test(`deleting a conversation blocks ${kind} retries across REST, MCP and restart`, async () => {
    const f = fixture();
    const client = externalRequests(f);
    const input = {
      idempotency_key: 'original-message',
      sender: client.sender,
      ...(kind === 'ask'
        ? { question: 'Private question?' }
        : { text: 'Private notice', priority: 'pause' }),
    };
    const path = 'messages/' + kind;
    try {
      const first = await client.rest(path, input);
      expect(first.status).toBe(200);
      const old = (await first.json()) as MessageView;
      const a = old.message.sessionId;
      if (kind === 'ask') {
        await f.runtime.messages.answer(old.message.id, 'Private answer');
        expect(
          await (await client.rest('messages/get', { message_id: old.message.id })).json(),
        ).toMatchObject({ details: { answer: { text: 'Private answer' } } });
      }
      const selected = (await (
        await f.request('/v1/conversations', 'POST', 'new')
      ).json()) as ConversationSelection;
      const b = selected.snapshot.session.id;
      expect((await client.mcp(kind, input)).result).toMatchObject({
        structuredContent: { message: { id: old.message.id } },
      });
      const deletion = await f.request(
        '/v1/conversations/' + conversationId(a),
        'DELETE',
        'delete',
      );
      expect(deletion.status).toBe(200);

      const rejected = await client.rest(path, input);
      expect(f.runtime.store.messages(b)).toEqual([]);
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toEqual({ error: deletedRetry });

      f.restart();
      const phone = call(f.runtime.url);
      await phone.ready;
      try {
        expect((await client.mcp(kind, input)).error).toMatchObject({ message: deletedRetry });
        const live = f.lives.get(b)!;
        expect(live.received).toEqual([]);
        expect(f.runtime.store.messages(b)).toEqual([]);
        expect(f.runtime.store.snapshot(b).requests).toEqual([]);
        expect(f.runtime.store.record(old.message.id)).toBeUndefined();
        if (old.details.requestId)
          expect(f.runtime.store.record(old.details.requestId)).toBeUndefined();
        expect((await client.rest('messages/get', { message_id: old.message.id })).status).toBe(
          400,
        );
        expect(
          (await client.mcp('messages/get', { message_id: old.message.id })).error,
        ).toBeDefined();
        expect((await f.request('/v1/conversations/' + conversationId(a))).status).toBe(404);
      } finally {
        phone.socket.close();
        await phone.closed;
      }

      // A new request and a different token with the same display name can still queue in B.
      const fresh = await client.rest(path, { ...input, idempotency_key: 'fresh-message' });
      expect(await fresh.json()).toMatchObject({ message: { sessionId: b } });
      const other = await client.rest(path, input, client.second);
      expect(await other.json()).toMatchObject({ message: { sessionId: b } });

      const folder = join(f.cwd, 'another-folder');
      mkdirSync(folder);
      f.restart(folder);
      const separate = await client.rest(path, input);
      expect(separate.status).toBe(200);
      const message = (await separate.json()) as MessageView;
      expect(f.runtime.store.session(message.message.sessionId).folder).toBe(folder);
    } finally {
      f.close();
    }
  });
}

test('deleting a completed external job keeps retries from starting another backend submission', async () => {
  const f = fixture(2);
  const client = externalRequests(f);
  const input = { agent: 'worker', prompt: 'Private prompt', idempotency_key: 'original-job' };
  const submissions = () =>
    f.agents.flatMap((agent) => agent.submissions.map(({ taskId }) => taskId));
  try {
    const submitted = await client.mcp('agent_submit', input);
    expect(submitted.error).toBeUndefined();
    const { taskId } = submitted.result['structuredContent'] as { taskId: TaskId };
    const task = await runningTask(f.runtime.store, taskId);
    const { sessionId: a } = task;
    expect(submissions()).toEqual([taskId]);

    const selected = (await (
      await f.request('/v1/conversations', 'POST', 'new')
    ).json()) as ConversationSelection;
    const b = selected.snapshot.session.id;
    const deleteA = () => f.request('/v1/conversations/' + conversationId(a), 'DELETE', 'delete');
    expect((await deleteA()).status).toBe(409);
    expect(await (await client.rest('agents/submit', input)).json()).toMatchObject({ taskId });
    expect(submissions()).toEqual([taskId]);

    const backend = f.agents[0]!;
    backend.completed = true;
    backend.observer!({
      type: 'completed',
      taskId,
      agentId: backend.submissions[0]!.agentId,
      backendGen: backend.backendGen,
      output: 'Private result',
    });
    expect(await (await client.rest('agents/result', { task_id: taskId })).json()).toMatchObject({
      state: 'completed',
      output: 'Private result',
    });
    expect((await deleteA()).status).toBe(200);
    expect((await client.mcp('agent_submit', input)).error).toMatchObject({
      message: deletedRetry,
    });
    expect(submissions()).toEqual([taskId]);
    expect(f.runtime.store.snapshot(b).tasks).toEqual([]);

    f.restart();
    const retried = await client.rest('agents/submit', input);
    expect(retried.status).toBe(409);
    expect(await retried.json()).toEqual({ error: deletedRetry });
    expect(submissions()).toEqual([taskId]);
    expect(f.runtime.store.snapshot(b).tasks).toEqual([]);
    expect(f.runtime.store.messages(b)).toEqual([]);
    expect(f.runtime.store.record(taskId)).toBeUndefined();
    expect((await client.rest('agents/result', { task_id: taskId })).status).toBe(404);
    expect((await client.mcp('agent_result', { task_id: taskId })).error).toBeDefined();

    const fresh = await client.rest('agents/submit', { ...input, idempotency_key: 'fresh-job' });
    expect(fresh.status).toBe(200);
    const next = (await fresh.json()) as { taskId: TaskId };
    expect((await runningTask(f.runtime.store, next.taskId)).sessionId).toBe(b);
    const other = await client.rest('agents/submit', input, client.second);
    expect(other.status).toBe(200);
    const separate = (await other.json()) as { taskId: TaskId };
    expect((await runningTask(f.runtime.store, separate.taskId)).sessionId).toBe(b);
    expect(submissions()).toEqual([taskId, next.taskId, separate.taskId]);

    const folder = join(f.cwd, 'another-folder');
    mkdirSync(folder);
    f.restart(folder);
    const parallel = await client.rest('agents/submit', input);
    expect(parallel.status).toBe(200);
    const job = (await parallel.json()) as { taskId: TaskId };
    const owner = await runningTask(f.runtime.store, job.taskId);
    expect(f.runtime.store.session(owner.sessionId).folder).toBe(folder);
    expect(submissions()).toEqual([taskId, next.taskId, separate.taskId, job.taskId]);
  } finally {
    f.close();
  }
});

async function submitMessageTask(
  f: ReturnType<typeof fixture>,
  client: ReturnType<typeof externalRequests>,
  title: string,
) {
  const submitted = await client.rest('agents/submit', {
    agent: 'worker',
    prompt: title,
    idempotency_key: title,
  });
  expect(submitted.status).toBe(200);
  const { taskId } = (await submitted.json()) as { taskId: TaskId };
  await runningTask(f.runtime.store, taskId);
  return taskId;
}

async function messageResponse(response: Response, status = 200): Promise<MessageView> {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as MessageView;
}

test('progress replacement follows the authenticated sender and explicit task across conversations', async () => {
  const f = fixture(2);
  const client = externalRequests(f);
  try {
    const first = await submitMessageTask(f, client, 'Run tests');
    const second = await submitMessageTask(f, client, 'Build site');
    const owner = f.runtime.store.record(first)!.sessionId;
    const callA = call(f.runtime.url);
    await callA.ready;
    const b = (await (
      await f.request('/v1/conversations', 'POST', 'test-progress-b')
    ).json()) as ConversationSelection;
    await callA.closed;
    const callB = call(f.runtime.url, b);
    await callB.ready;
    const notify = (key: string, taskId?: TaskId, headers?: typeof client.second) =>
      client.rest(
        'messages/notify',
        {
          sender: client.sender,
          text: key,
          key: 'progress',
          priority: 'pause',
          idempotency_key: key,
          ...(taskId ? { task_id: taskId } : { conversation_id: conversationId(owner) }),
        },
        headers,
      );

    const initial = await messageResponse(await notify('tests-initial', first));
    const site = await messageResponse(await notify('site', second));
    const latest = await messageResponse(await notify('tests-latest', first));
    const free = await messageResponse(await notify('free'));
    expect((await notify('site', second, client.second)).status).toBe(400);
    expect(
      (await client.rest('messages/get', { message_id: site.message.id }, client.second)).status,
    ).toBe(400);
    expect(
      (await client.rest('messages/cancel', { message_id: site.message.id }, client.second)).status,
    ).toBe(400);
    expect((await notify('tests-latest', second)).status).toBe(409);
    const latestFree = await messageResponse(await notify('latest-free'));
    expect(f.runtime.store.messages(b.snapshot.session.id)).toEqual([]);
    expect(f.runtime.store.conversations.selected(f.cwd)).toBe(b.snapshot.session.id);

    f.restart();
    const get = async (view: MessageView) =>
      messageResponse(await client.rest('messages/get', { message_id: view.message.id }));
    const saved = await Promise.all([initial, site, latest, free, latestFree].map(get));
    expect(saved.map((view) => view.message.state)).toEqual([
      'superseded',
      'queued',
      'queued',
      'superseded',
      'queued',
    ]);
    expect(saved.map((view) => view.details.taskId)).toEqual([
      first,
      second,
      first,
      undefined,
      undefined,
    ]);
    expect((await messageResponse(await notify('tests-latest', first))).message).toEqual(
      latest.message,
    );
    expect(f.runtime.store.messages(b.snapshot.session.id)).toEqual([]);
    expect(f.agents.flatMap((agent) => agent.submissions)).toHaveLength(2);
  } finally {
    f.close();
  }
});

test('two identical questions retain their distinct task and reply route in the original history', async () => {
  const f = fixture(2);
  const client = externalRequests(f);
  try {
    const first = await submitMessageTask(f, client, 'Run tests');
    const second = await submitMessageTask(f, client, 'Build site');
    const owner = f.runtime.store.record(first)!.sessionId;
    const a = conversationId(owner);
    const callA = call(f.runtime.url);
    await callA.ready;
    const b = (await (
      await f.request('/v1/conversations', 'POST', 'test-questions-b')
    ).json()) as ConversationSelection;
    await callA.closed;
    const callB = call(f.runtime.url, b);
    await callB.ready;
    const ask = async (key: string, taskId?: TaskId) =>
      messageResponse(
        await client.rest('messages/ask', {
          sender: client.sender,
          question: 'Which branch?',
          idempotency_key: key,
          conversation_id: a,
          ...(taskId ? { task_id: taskId } : {}),
        }),
      );
    const tests = await ask('question-tests', first);
    const site = await ask('question-site', second);
    const unbound = await ask('question-unbound');
    const views = [tests, site, unbound];
    const get = async (view: MessageView) =>
      messageResponse(await client.rest('messages/get', { message_id: view.message.id }));

    f.restart();
    expect(f.runtime.store.messages(b.snapshot.session.id)).toEqual([]);
    expect((await Promise.all(views.map(get))).map((view) => view.details.taskId)).toEqual([
      first,
      second,
      undefined,
    ]);
    const history = (await (await f.request('/v1/conversations/' + a)).json()) as ConversationView;
    expect(
      views.map(
        (view) => history.entries.find((entry) => entry.messageId === view.message.id)?.taskId,
      ),
    ).toEqual([first, second, undefined]);
    expect(f.runtime.store.conversations.selected(f.cwd)).toBe(b.snapshot.session.id);
    expect(
      JSON.parse((await f.runtime.tools.invoke('status', statusArgs(second))).text),
    ).toMatchObject({
      status: 'succeeded',
      result: { id: second, available: true },
    });
    await f.request('/v1/conversations/' + a + '/resume', 'POST', 'test-questions-resume');
    const open = f.runtime.inputs.list();
    expect(
      views.map(
        (view) => open.find((input) => input.requestId === view.details.requestId)?.relatedTaskId,
      ),
    ).toEqual([first, second, undefined]);
    const status = await f.runtime.tools.invoke('status', statusArgs(second));
    expect(JSON.parse(status.text)).toMatchObject({
      status: 'succeeded',
      result: {
        title: 'Build site',
        requests: [{ relatedTaskId: second, details: { messageId: site.message.id } }],
      },
    });
    const answer = await f.runtime.tools.invoke(
      'answer',
      answerArgs(site.message.id, { text: 'release' }),
    );
    expect(JSON.parse(answer.text)).toMatchObject({ status: 'succeeded' });

    f.restart();
    expect((await get(tests)).details.answer).toBeUndefined();
    expect((await get(unbound)).details.taskId).toBeUndefined();
    expect((await get(site)).details.answer?.text).toBe('release');
    expect(f.runtime.store.openRequests(owner).map(({ id }) => id)).toEqual([
      tests.details.requestId!,
      unbound.details.requestId!,
    ]);
    const withdrawn = await messageResponse(
      await client.rest('messages/cancel', { message_id: tests.message.id }),
    );
    expect(withdrawn.message.state).toBe('withdrawn');
    expect((await get(site)).details.answer?.text).toBe('release');
    expect(f.agents.flatMap((agent) => agent.submissions)).toHaveLength(2);
  } finally {
    f.close();
  }
});

test('an accepted question outlives its task but further messages require an open task', async () => {
  const f = fixture(2);
  const client = externalRequests(f);
  try {
    const taskId = await submitMessageTask(f, client, 'Prepare tests');
    const unknownTask = await submitMessageTask(f, client, 'Check the build');
    const backend = f.agents[0]!;
    const { agentId } = backend.submissions[0]!;
    const { backendGen } = backend;
    const eventTask = { taskId, agentId, backendGen };
    const owner = f.runtime.store.record(taskId)!.sessionId;
    const input = {
      sender: client.sender,
      task_id: taskId,
      question: 'Which branch next?',
      idempotency_key: 'next-branch',
      expires_in: 300,
    };
    const accepted = await messageResponse(await client.rest('messages/ask', input));
    const requestId = accepted.details.requestId!;
    const b = (await (
      await f.request('/v1/conversations', 'POST', 'test-terminal-b')
    ).json()) as ConversationSelection;
    const callB = call(f.runtime.url, b);
    await callB.ready;
    backend.observer!({ type: 'lost', ...eventTask, taskId: unknownTask });
    expect(f.runtime.store.record(unknownTask)?.state).toBe('unknown');
    expect(
      (
        await client.rest('messages/ask', {
          ...input,
          task_id: unknownTask,
          idempotency_key: 'during-unknown',
        })
      ).status,
    ).toBe(409);

    const permissionId = parseId('req', 'req_' + '7'.repeat(26));
    backend.observer!({
      type: 'request',
      ...eventTask,
      request: {
        requestId: permissionId,
        correlationId: 'tests',
        source: 'worker',
        kind: 'permission',
        question: 'Run tests?',
        options: [{ id: 'once', label: 'Allow once', kind: 'allow_once' }],
        details: {},
        taskId,
        backendGen,
        relatedTaskId: parseId('task', 'task_' + '7'.repeat(26)),
      },
    });
    expect(f.runtime.store.record(permissionId)).toMatchObject({
      state: 'open',
      data: { input: { taskId } },
    });
    expect(f.runtime.store.record(permissionId)?.data).not.toHaveProperty('input.relatedTaskId');
    backend.completed = true;
    const completed = {
      type: 'completed',
      ...eventTask,
      output: 'Tests finished',
    } as const;
    backend.observer!(completed);
    backend.observer!(completed);
    expect(f.runtime.store.record(taskId)).toMatchObject({
      state: 'completed',
      data: { output: 'Tests finished' },
    });
    expect(f.runtime.store.record(permissionId)?.state).toBe('expired');
    expect(f.runtime.store.record(requestId)?.state).toBe('open');
    expect(
      (await client.rest('messages/ask', { ...input, idempotency_key: 'after-completion' })).status,
    ).toBe(409);
    expect(
      (
        await client.rest('messages/notify', {
          task_id: taskId,
          sender: client.sender,
          text: 'Late update',
          priority: 'pause',
        })
      ).status,
    ).toBe(409);
    expect(f.runtime.store.messages(b.snapshot.session.id)).toEqual([]);

    f.restart();
    expect((await messageResponse(await client.rest('messages/ask', input))).message).toEqual(
      accepted.message,
    );
    expect(await (await client.rest('agents/result', { task_id: taskId })).json()).toMatchObject({
      taskId,
      state: 'completed',
      output: 'Tests finished',
    });
    const history = (await (
      await f.request('/v1/conversations/' + conversationId(owner))
    ).json()) as ConversationView;
    expect(
      history.entries.filter(({ taskId: id, text }) => id === taskId && text === 'Tests finished'),
    ).toHaveLength(1);
    expect(f.runtime.store.conversations.selected(f.cwd)).toBe(b.snapshot.session.id);
    await f.request(
      '/v1/conversations/' + conversationId(owner) + '/resume',
      'POST',
      'test-terminal-resume',
    );
    expect(f.runtime.inputs.list()).toMatchObject([{ requestId, relatedTaskId: taskId }]);
    const answer = (text: string) =>
      f.runtime.tools.invoke('answer', answerArgs(accepted.message.id, { text }));
    const replies = await Promise.all([answer('release'), answer('wrong')]);
    expect(replies.map((reply) => (JSON.parse(reply.text) as { status: string }).status)).toEqual([
      'succeeded',
      'failed',
    ]);
    const saved = await messageResponse(
      await client.rest('messages/get', { message_id: accepted.message.id }),
    );
    expect(saved.details).toMatchObject({ taskId, answer: { requestId, text: 'release' } });
    expect(f.runtime.store.record(unknownTask)?.state).toBe('unknown');
    expect(f.agents.flatMap((agent) => agent.submissions.map(({ taskId }) => taskId))).toEqual([
      taskId,
      unknownTask,
    ]);
  } finally {
    f.close();
  }
});
