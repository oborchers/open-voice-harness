import { statusArgs, answerArgs } from '../fixtures/tool-args';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FakeAgent } from '@ovh/agents';
import { conversationId, taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { geminiPeer } from './live-tool-helper';
import type {
  AgentStatus,
  AgentSubmission,
  ExternalInput,
  JsonValue,
  LiveSocketEvents,
  PendingInput,
  AgentTaskPage,
  TaskId,
  TaskText,
} from '@ovh/core/contracts';
import { answerOffers } from '../fixtures/voice-offer';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(extra = '', capacity = 4, adapter: 'gpt-live' | 'gemini-live' = 'gpt-live') {
  const gemini = adapter === 'gemini-live' ? geminiPeer() : undefined;
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-voice-tasks-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const example = readFileSync('examples/german/profile.toml', 'utf8');
  const profile = gemini
    ? example
        .replace('adapter = "gpt-live"', 'adapter = "gemini-live"')
        .replace(
          '[profile.live.adapters.gpt-live]',
          '[profile.live.adapters.gemini-live]\nmodel = "gemini-live-1"\n\n[profile.live.adapters.gpt-live]',
        )
    : example;
  writeFileSync(
    join(home, 'config.toml'),
    profile.replace('[profile]', `[profile]\nagent_process_limit=${capacity}`) +
      '\n[profile.agents.worker]\nbackend="scripted"\n' +
      extra,
  );
  let provider!: LiveSocketEvents;
  let state: AgentStatus = 'running';
  let failStatus = false;
  let statusReads = 0;
  let backendGeneration = 1;
  let cancellations = 0;
  const submitted: AgentSubmission[] = [];
  const steered: { taskId: TaskId; prompt: TaskText }[] = [];
  const outputs = new Map<string, ReturnType<typeof deferred<ExternalInput>>>();
  const requests: Record<string, unknown>[] = [];
  const ready = deferred<void>();
  const runtime = start(
    { cwd, home, port: 0 },
    {
      liveSockets: gemini?.factory ?? {
        open: (events) => {
          provider = events;
          queueMicrotask(() => events.open());
          return {
            close() {},
            send(line) {
              const value = JSON.parse(line) as {
                type: string;
                item: { call_id: string; output: string };
              };
              requests.push(JSON.parse(line) as Record<string, unknown>);
              // The provider fixture replays calls from the same session across connections.
              if (value.type === 'session.start')
                queueMicrotask(() =>
                  events.message(
                    JSON.stringify({ type: 'session.started', session: { id: 'voice-tasks' } }),
                  ),
                );
              if (value.type === 'response.item.create')
                outputs
                  .get(value.item.call_id)
                  ?.resolve(
                    (JSON.parse(value.item.output) as { external: ExternalInput }).external,
                  );
              return true;
            },
          };
        },
      },
      agents: {
        backends: new Map([
          [
            'scripted',
            ({ id, name }) => {
              const backend = new FakeAgent(id);
              return {
                connect: () => Promise.resolve(),
                backend: {
                  get backendGen() {
                    return backendGeneration;
                  },
                  capabilities: { ...backend.capabilities, steer: name === 'worker' },
                  listAgents: () => backend.listAgents(),
                  startAgent: (input) => backend.startAgent(input),
                  attach: (agent, ref) => backend.attach(agent, ref),
                  subscribe: (listener) => backend.subscribe(listener),
                  submit: (input) => {
                    submitted.push(input);
                    return backend.submit(input);
                  },
                  status: () => {
                    statusReads++;
                    if (failStatus) throw new Error('Backend offline');
                    return state;
                  },
                  result: (taskId) => ({ taskId, state, output: 'Observed progress' }),
                  steer: (taskId, prompt) => {
                    steered.push({ taskId, prompt });
                    return Promise.resolve();
                  },
                  cancel: (taskId) => {
                    cancellations++;
                    return backend.cancel(taskId);
                  },
                  answerRequest: (answer) => backend.answerRequest(answer),
                  close: () => backend.close(),
                },
              };
            },
          ],
        ]),
      },
    },
  );
  runtime.live.subscribe((event) => {
    if (event.type === 'ready') ready.resolve();
  });
  let client = new WebSocket(runtime.url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
  answerOffers(client);
  client.onopen = () =>
    client.send(
      JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
    );
  const call = async (name: string, args: JsonValue, id: string) => {
    if (gemini) {
      // Every request of the caller is new input, so the same arguments are a new call.
      gemini.input('Go on.');
      const result = gemini.result(id);
      gemini.call({ id, name, args });
      return (await result).response.output;
    }
    const output = deferred<ExternalInput>();
    outputs.set(id, output);
    const event = (value: object) =>
      provider.message(JSON.stringify({ type: 'response.event', delegation_id: id, event: value }));
    event({ type: 'response.created', response: { id } });
    event({
      type: 'response.output_item.done',
      response_id: id,
      item: { type: 'function_call', name, call_id: id, arguments: JSON.stringify(args) },
    });
    event({ type: 'response.completed', response: { id } });
    const envelope = await output.promise;
    return JSON.parse(envelope.text) as { status: string; result: JsonValue };
  };
  const answer = (request: PendingInput, option: string | null, id: string, outcome = 'answered') =>
    call(
      'answer',
      answerArgs(request.requestId, {
        option_id: option,
        ...(outcome === 'declined' ? { decline: true } : {}),
      }),
      id,
    );
  return {
    runtime,
    ready: ready.promise,
    call,
    answer,
    requests,
    submitted,
    steered,
    async reconnect() {
      const closed = deferred<void>();
      client.onclose = () => closed.resolve();
      client.send(JSON.stringify({ type: 'finish' }));
      await closed.promise;
      const online = deferred<void>();
      const unsubscribe = runtime.live.subscribe((event) => {
        if (event.type === 'ready') online.resolve();
      });
      client = new WebSocket(runtime.url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
      answerOffers(client);
      client.onopen = () =>
        client.send(
          JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
        );
      await online.promise;
      unsubscribe();
    },
    statusReads: () => statusReads,
    replaceAgentConnection: () => {
      backendGeneration++;
    },
    cancellations: () => cancellations,
    state: (next: AgentStatus) => {
      state = next;
    },
    failStatus: () => {
      failStatus = true;
    },
    close() {
      client.close();
      runtime.close();
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}
async function submit(s: ReturnType<typeof fixture>, agent = 'worker') {
  await s.ready;
  const result = await s.call(
    'agent_submit',
    { agent, prompt: 'Research game reviews', idempotency_key: agent },
    'submit-' + agent,
  );
  expect(result.status).toBe('succeeded');
  await new Promise<void>((resolve) => setImmediate(resolve));
  return (result.result as { taskId: TaskId }).taskId;
}
async function cancel(s: ReturnType<typeof fixture>, taskId: TaskId, id: string) {
  const result = await s.call('agent_cancel', { task_id: taskId }, id);
  expect(result).toMatchObject({ status: 'succeeded', result: { state: 'confirmation_required' } });
  return (result.result as unknown as { request: PendingInput }).request;
}

test('voice reads real task state, steers once, and cancels only after target readback and exact confirmation', async () => {
  const s = fixture();
  try {
    await s.ready;
    expect(await s.call('status', statusArgs(null), 'empty')).toMatchObject({
      status: 'succeeded',
      result: { tasks: [], total: 0, offset: 0, nextOffset: null },
    });
    const unavailable = await s.call(
      'agent_submit',
      { agent: 'codex', prompt: 'Research game reviews', idempotency_key: 'unavailable' },
      'codex',
    );
    expect(unavailable).toMatchObject({
      status: 'failed',
      result: { error: 'Unknown agent: codex. Configured agents: worker' },
    });
    expect(s.submitted).toHaveLength(0);
    const taskId = await submit(s);
    expect(s.submitted[0]).toMatchObject({ title: 'Research game reviews' });
    expect(await s.call('status', statusArgs(null), 'tasks')).toMatchObject({
      status: 'succeeded',
      result: {
        tasks: [
          {
            taskId,
            agent: 'worker',
            title: 'Research game reviews',
            state: 'running',
            output: 'Observed progress',
          },
        ],
        total: 1,
        offset: 0,
        nextOffset: null,
      },
    });
    s.state('waiting_input');
    expect(await s.call('status', statusArgs(taskId), 'status')).toMatchObject({
      status: 'succeeded',
      result: { taskId, state: 'waiting_input' },
    });
    const steer = answerArgs(taskId, { text: 'Include the release date' });
    expect(await s.call('answer', steer, 'steer')).toMatchObject({
      result: { taskId, state: 'requested' },
    });
    await s.reconnect();
    await s.call('answer', steer, 'steer');
    expect(s.steered).toEqual([{ taskId, prompt: taskText('Include the release date') }]);
    const request = await cancel(s, taskId, 'cancel');
    expect(s.cancellations()).toBe(0);
    expect(request.question).toBe(
      'Soll ich die Aufgabe Research game reviews beim Agenten worker abbrechen?',
    );
    expect(request.details).toMatchObject({
      taskId,
      agent: 'worker',
      title: 'Research game reviews',
      action: 'agent_cancel',
    });
    expect(request.expiresAt).toBeUndefined();
    await s.reconnect();
    expect(await cancel(s, taskId, 'cancel')).toEqual(request);
    expect(await cancel(s, taskId, 'cancel-again')).toMatchObject(request);
    expect(s.runtime.inputs.list()).toHaveLength(1);
    expect((await s.answer(request, 'invented', 'invalid')).status).toBe('failed');
    expect(s.cancellations()).toBe(0);
    await s.answer(request, 'continue', 'no');
    expect(s.cancellations()).toBe(0);
    const second = await cancel(s, taskId, 'cancel-second');
    await s.answer(second, 'cancel', 'yes');
    await s.reconnect();
    await s.answer(second, 'cancel', 'yes');
    await s.answer(second, 'cancel', 'yes-new-call');
    expect(s.cancellations()).toBe(1);
    expect(s.runtime.agents.result(taskId).state).toBe('cancel_requested');
    const sessionId = s.runtime.store.events(0)[0]!.sessionId;
    expect(
      s.runtime.store.calls(sessionId).filter((entry) => entry.state === 'failed'),
    ).toHaveLength(2);
    expect(s.runtime.store.calls(sessionId).every((entry) => entry.state !== 'running')).toBe(true);
    const startup = s.requests.find((value) => value['type'] === 'session.start') as {
      session: { instructions: string; delegation: { responses: { instructions: string } } };
    };
    for (const instructions of [
      startup.session.instructions,
      startup.session.delegation.responses.instructions,
    ]) {
      expect(instructions).toContain('nur nach status');
      expect(instructions).toContain('Ist er nicht konfiguriert');
      expect(instructions).toContain('nicht zusätzlich selbst im Web');
      expect(instructions).toContain('Nutzerantwort');
      expect(instructions).toContain(
        'If a tool that forwards a question to another session fails, state the failure and wait.',
      );
      expect(instructions).toContain('local agents (kind local_agent), not sessions');
    }
  } finally {
    s.close();
  }
});

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} verifies the exact follow-up target and never submits a replacement`, async () => {
    const s = fixture('[profile.agents.other]\nbackend="scripted"\n', 4, adapter);
    try {
      const supported = await submit(s);
      const unsupported = await submit(s, 'other');
      const steer = (taskId: TaskId, id: string) =>
        s.call('answer', answerArgs(taskId, { text: 'Only run the tests' }), id);
      expect(await s.call('agent_list', {}, 'agents')).toMatchObject({
        result: [
          { name: 'worker', capabilities: { steer: true } },
          { name: 'other', capabilities: { steer: false } },
        ],
      });
      const page = await s.call('status', statusArgs(null), 'tasks');
      const { tasks } = page.result as { tasks: { taskId: TaskId }[] };
      expect(tasks).toHaveLength(2);
      expect(tasks.find(({ taskId }) => taskId === supported)).toMatchObject({
        agent: 'worker',
        state: 'running',
        canSteer: true,
      });
      expect(tasks.find(({ taskId }) => taskId === unsupported)).toMatchObject({
        agent: 'other',
        state: 'running',
        canSteer: false,
      });
      expect(await s.call('status', statusArgs(unsupported), 'other')).toMatchObject({
        result: { taskId: unsupported, canSteer: false },
      });
      expect(await steer(unsupported, 'unsupported')).toMatchObject({
        status: 'failed',
        result: { error: 'Follow-up not accepted: Steering unavailable for this agent.' },
      });
      expect(await steer(supported, 'supported')).toMatchObject({
        status: 'succeeded',
        result: { taskId: supported, state: 'requested' },
      });
      // The peer changes state before the next request, without a new status read by the caller.
      s.state('unknown');
      expect(await steer(supported, 'unknown')).toMatchObject({
        status: 'failed',
        result: { error: 'Follow-up not accepted: Task status is unknown.' },
      });
      expect(await s.call('status', statusArgs(supported), 'unknown-status')).toMatchObject({
        result: { taskId: supported, state: 'unknown', canSteer: false },
      });
      s.state('completed');
      expect(await steer(unsupported, 'ended')).toMatchObject({ status: 'failed' });
      expect(await s.call('status', statusArgs(unsupported), 'ended-status')).toMatchObject({
        result: { taskId: unsupported, state: 'completed', canSteer: false },
      });
      expect(s.steered).toEqual([{ taskId: supported, prompt: taskText('Only run the tests') }]);
      expect(s.submitted.map(({ taskId }) => taskId)).toEqual([supported, unsupported]);
    } finally {
      s.close();
    }
  });
}

test('decline and configured expiry never cancel, while direct cancellation stays direct', async () => {
  const s = fixture('requestTimeoutMs=100\n');
  try {
    const taskId = await submit(s);
    const request = await cancel(s, taskId, 'decline');
    await s.answer(request, null, 'declined', 'declined');
    expect(s.cancellations()).toBe(0);
    const expiry = await cancel(s, taskId, 'expire');
    expect(expiry.expiresAt).toBeString();
    const expired = deferred<void>();
    s.runtime.store.subscribe((event) => {
      if (
        event.type === 'record.changed' &&
        (event.data as { id?: string; state?: string }).id === expiry.requestId &&
        (event.data as { state?: string }).state === 'expired'
      )
        expired.resolve();
    });
    await expired.promise;
    expect((await s.answer(expiry, 'cancel', 'late')).status).toBe('failed');
    expect(s.cancellations()).toBe(0);
    await s.runtime.agents.cancel(taskId);
    expect(s.cancellations()).toBe(1);
    expect(s.runtime.inputs.list()).toEqual([]);
  } finally {
    s.close();
  }
});

test('finished tasks are listed accurately, reject follow-ups and do not open cancellation questions', async () => {
  const s = fixture();
  try {
    const taskId = await submit(s);
    s.state('completed');
    expect(
      (await s.call('answer', answerArgs(taskId, { text: 'More work' }), 'late-steer')).status,
    ).toBe('failed');
    expect(await s.call('status', statusArgs(null), 'done-list')).toMatchObject({
      result: { tasks: [{ state: 'completed', canSteer: false }] },
    });
    expect(await s.call('agent_cancel', { task_id: taskId }, 'done-cancel')).toMatchObject({
      result: { state: 'completed' },
    });
    expect(s.runtime.inputs.list()).toEqual([]);
    expect(s.steered).toEqual([]);
    expect(s.cancellations()).toBe(0);
  } finally {
    s.close();
  }
});

test('a failed status read is explicit instead of repeating a stale running state', async () => {
  const s = fixture();
  try {
    const taskId = await submit(s);
    s.failStatus();
    expect(await s.call('status', statusArgs(null), 'offline')).toMatchObject({
      result: {
        tasks: [{ state: 'unknown', statusError: 'Task status unavailable', canSteer: false }],
      },
    });
    expect(
      await s.call('answer', answerArgs(taskId, { text: 'More work' }), 'offline-steer'),
    ).toMatchObject({
      status: 'failed',
      result: { error: 'Follow-up not accepted: Task status is unknown.' },
    });
    expect(s.steered).toEqual([]);
  } finally {
    s.close();
  }
});

test('a replaced agent connection cannot take a follow-up for its previous task', async () => {
  const s = fixture();
  try {
    const taskId = await submit(s);
    s.replaceAgentConnection();
    expect(await s.call('status', statusArgs(taskId), 'stale-status')).toMatchObject({
      result: { taskId, state: 'running', canSteer: false },
    });
    expect(
      await s.call('answer', answerArgs(taskId, { text: 'More work' }), 'stale-steer'),
    ).toMatchObject({
      status: 'failed',
      result: { error: 'Follow-up not accepted: Steering unavailable for this task connection.' },
    });
    expect(s.steered).toEqual([]);
    expect(s.submitted.map((task) => task.taskId)).toEqual([taskId]);
  } finally {
    s.close();
  }
});

test('task pages put active work first, retain recent finished work and read only the requested page', async () => {
  const s = fixture('maxConcurrentTasks=13\n', 13);
  try {
    await s.ready;
    for (let index = 0; index < 13; index++) {
      await s.call(
        'agent_submit',
        { agent: 'worker', prompt: `Active ${index}`, idempotency_key: `page-${index}` },
        `submit-page-${index}`,
      );
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    const sessionId = s.runtime.store.events(0)[0]!.sessionId;
    for (let index = 0; index < 12; index++) {
      s.runtime.store.putRecord({
        id: parseId('task', `task_${String(100 - index).padStart(26, '0')}`),
        sessionId,
        conversationId: conversationId(sessionId),
        state: 'completed',
        data: {
          agent: 'worker',
          title: `Finished ${index}`,
          finishedAt: new Date(Date.UTC(2026, 11, 12, 0, index)).toISOString(),
          output: 'Done',
        },
      });
    }
    const foreign = s.runtime.store.create('/foreign-task-session');
    s.runtime.store.putRecord({
      id: parseId('task', 'task_' + '9'.repeat(26)),
      sessionId: foreign.id,
      conversationId: foreign.conversationId,
      state: 'running',
      data: { agent: 'worker', title: 'Foreign task' },
    });
    const page = async (offset: number, id: string) => {
      const output = await s.call('status', statusArgs(null, { offset }), id);
      expect(output.status).toBe('succeeded');
      return output.result as unknown as AgentTaskPage;
    };
    const first = await page(0, 'page-first');
    expect(first).toMatchObject({ total: 25, offset: 0, nextOffset: 10 });
    expect(first.tasks).toHaveLength(10);
    expect(first.tasks.every((task) => task.state === 'running')).toBe(true);
    expect(s.statusReads()).toBe(10);
    const second = await page(first.nextOffset!, 'page-second');
    expect(second.tasks).toHaveLength(10);
    expect(second.tasks.slice(0, 3).every((task) => task.state === 'running')).toBe(true);
    expect(second.tasks.slice(3).map((task) => task.title)).toEqual([
      'Finished 11',
      'Finished 10',
      'Finished 9',
      'Finished 8',
      'Finished 7',
      'Finished 6',
      'Finished 5',
    ]);
    expect(second).toMatchObject({ total: 25, offset: 10, nextOffset: 20 });
    expect(s.statusReads()).toBe(13);
    const third = await page(second.nextOffset!, 'page-third');
    expect(third.tasks.map((task) => task.title)).toEqual([
      'Finished 4',
      'Finished 3',
      'Finished 2',
      'Finished 1',
      'Finished 0',
    ]);
    expect(third).toMatchObject({ total: 25, offset: 20, nextOffset: null });
    expect(
      new Set([...first.tasks, ...second.tasks, ...third.tasks].map((task) => task.taskId)).size,
    ).toBe(25);
    expect(await page(100, 'page-beyond')).toMatchObject({
      tasks: [],
      total: 25,
      offset: 100,
      nextOffset: null,
    });
    expect(s.statusReads()).toBe(13);
    for (const offset of [-1, 0.5])
      expect(
        (await s.call('status', statusArgs(null, { offset }), `invalid-offset-${offset}`)).status,
      ).toBe('failed');
  } finally {
    s.close();
  }
});

test('explicit voice conversation end clears session approvals while the server and task keep running', async () => {
  const s = fixture();
  try {
    const taskId = await submit(s);
    let next = 0;
    const add = () => {
      const input: PendingInput = {
        requestId: parseId('req', 'req_' + String(++next).padStart(26, '0')),
        taskId,
        source: 'worker',
        kind: 'permission',
        correlationId: String(next),
        question: 'Run tests?',
        details: { command: `bun test file-${next}` },
        approval: { action: 'execute', target: 'bun test', context: '/work' },
        options: [{ id: 'once', kind: 'allow_once', label: 'Once' }],
      };
      s.runtime.inputs.add(input, async () => {});
      return input;
    };
    const before = s.requests.length;
    const first = add();
    const playback = new AttentionPlayback({
      attention: s.runtime.attention,
      live: s.runtime.live,
    });
    expect(playback.inject('pause')).toBe(true);
    const chunks = s.requests
      .slice(before)
      .filter((value) => value['type'] === 'session.commentary.append')
      .map((value) => JSON.parse(String(value['content'])) as { external?: ExternalInput })
      .filter((value) => value.external?.source === 'worker')
      .map((value) => value.external!.text)
      .join('');
    const delivered = JSON.parse(chunks) as { quote: string };
    const canonical = JSON.parse(delivered.quote) as PendingInput;
    expect(canonical.approval).toEqual({ action: 'execute', target: 'bun test', context: '/work' });
    expect(canonical.requestId).toBe(first.requestId);
    const approved = await s.call(
      'answer',
      answerArgs(first.requestId, { option_id: 'once', scope: 'session' }),
      'scope',
    );
    expect(approved).toMatchObject({ status: 'succeeded', result: { scope: 'session' } });
    add();
    await Promise.resolve();
    expect(s.runtime.inputs.list()).toEqual([]);
    await s.reconnect(); // Sends explicit finish, then starts another conversation.
    add();
    expect(s.runtime.inputs.list()).toHaveLength(1);
    expect((await s.runtime.agents.status(taskId)).state).toBe('running');
    const startup = s.requests.find((value) => value['type'] === 'session.start');
    expect(JSON.stringify(startup)).toContain('bun test für diese Aufgabe erlauben?');
  } finally {
    s.close();
  }
});
