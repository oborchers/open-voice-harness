import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import { definition } from '@ovh/tools';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  AgentId,
  ConversationAttachment,
  JsonValue,
  ModelTurn,
  PendingInput,
  RequestAnswer,
  TaskId,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, type GeminiFunctionCall } from './live-tool-helper';
import { virtualTime } from '../unit/time';

function fixture(
  extra: string,
  prepare?: (folder: string) => void,
  ports?: Parameters<typeof start>[1],
) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-tools-'));
  const cleanup: (() => void)[] = [];
  const time = virtualTime();
  const provider = geminiPeer();
  const profile = readFileSync('examples/gemini-live/profile.toml', 'utf8');
  writeFileSync(join(root, 'config.toml'), profile + extra);
  prepare?.(root);
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    { liveSockets: provider.factory, liveScheduler: time.scheduler, ...ports },
  );
  return {
    time,
    provider,
    runtime,
    root,
    audio: () => client(runtime.url, cleanup),
    close() {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

const automatic = '\n[profile.approvals]\nmode="auto"\n';

test('Gemini sends typed text directly during a call and uses the text model for images or offline turns', async () => {
  const turns: ModelTurn[] = [];
  const s = fixture(automatic, undefined, {
    textModel: {
      turn(input) {
        turns.push(input);
        return Promise.resolve({ text: 'Text model answered.', toolCalls: [], finish: 'stop' });
      },
    },
  });
  const { runtime, provider } = s;
  const id = runtime.messages.ports.sessionId;
  const base = `/v1/conversations/${runtime.store.session(id).conversationId}`;
  const post = (name: string, value: unknown, key: string) =>
    fetch(new URL(`${base}/${name}`, runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(value),
    });
  async function send(text: string, attachments?: ConversationAttachment['id'][]) {
    const response = await post(
      'messages',
      { text, ...(attachments ? { attachments } : {}) },
      text,
    );
    expect(response.status).toBe(200);
    const message = (await response.json()) as TypedMessage;
    const finished = () => {
      const current = runtime.store.typed.get(message.id);
      if (current && !['queued', 'running', 'sent'].includes(current.state)) return current;
    };
    const initial = finished();
    if (initial) return initial;
    return new Promise<TypedMessage>((resolve) => {
      const stop = runtime.store.subscribe(() => {
        const current = finished();
        if (current) {
          stop();
          resolve(current);
        }
      });
    });
  }
  try {
    expect(await send('Offline question')).toMatchObject({
      state: 'completed',
      response: 'Text model answered.',
    });
    expect(provider.frames).toHaveLength(0);
    await s.audio();
    expect(await send('Live question')).toMatchObject({ state: 'delivered' });
    expect(provider.frames.at(-1)?.realtimeInput?.text).toContain('Live question');
    expect(turns).toHaveLength(1);
    provider.emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5cAAAAASUVORK5CYII=';
    const upload = await post(
      'attachments',
      { name: 'pixel.png', mediaType: 'image/png', data: png },
      'pixel',
    );
    expect(upload.ok).toBe(true);
    const image = (await upload.json()) as ConversationAttachment;
    expect(await send('Describe the image', [image.id])).toMatchObject({
      state: 'completed',
      response: 'Text model answered.',
    });
    expect(
      turns.at(-1)?.attachments?.find(({ attachment }) => attachment.id === image.id),
    ).toMatchObject({ data: png });
    expect(JSON.stringify(provider.frames)).not.toContain(png);
    expect(
      runtime.store.conversations
        .history(id)
        .find(({ text, role }) => role === 'user' && text === 'Describe the image')?.attachments,
    ).toMatchObject([{ kind: 'image', name: 'pixel.png' }]);
  } finally {
    s.close();
  }
});

for (const interruption of ['provider cancellation', 'generation change']) {
  test(`native search distinguishes pending and running effects after ${interruption}`, async () => {
    const queries: string[] = [];
    let started!: () => void;
    let finish!: (value: Response) => void;
    const handlerStarted = new Promise<void>((resolve) => (started = resolve));
    const s = fixture(
      automatic + '\n[profile.tools.search]\nprovider="searxng"\nbase_url="http://127.0.0.1:8080"',
      (root) => {
        const code = [
          'const { arguments: { query } } = JSON.parse(await Bun.stdin.text());',
          "if (query === 'deny') process.exit(1);",
          "if (query === 'wait') { await Bun.write('hook-started', 'ready'); await Bun.sleep(3000); }",
        ].join('\n');
        writeFileSync(join(root, 'hook.mjs'), code);
        writeFileSync(
          join(root, 'hooks.toml'),
          `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=["hook.mjs"]`,
        );
      },
      {
        searchHttp(url) {
          const query = new URL(url).searchParams.get('q')!;
          queries.push(query);
          if (query === 'running') {
            started();
            return new Promise((resolve) => (finish = resolve));
          }
          return Promise.resolve(
            Response.json({ results: [{ title: 'Result', url: 'https://example.org/' }] }),
          );
        },
      },
    );
    const { provider, runtime } = s;
    try {
      await s.audio();
      const search = (id: string, query: string): GeminiFunctionCall => ({
        id,
        name: 'web_search',
        args: { query, count: null },
      });
      const deny = provider.result('deny');
      provider.call(search('deny', 'deny'));
      expect(await deny).toMatchObject({
        id: 'deny',
        name: 'web_search',
        response: { error: 'denied', output: { status: 'denied' } },
      });
      expect(queries).toEqual([]);

      const other = provider.result('other');
      provider.call(
        search('waiting', 'wait'),
        search('other', 'result'),
        search('running', 'running'),
      );
      await handlerStarted;
      const marker = join(s.root, 'hook-started');
      for (let i = 0; i < 100 && !existsSync(marker); i++) await Bun.sleep(10);
      expect(existsSync(marker)).toBe(true);
      expect(await other).toMatchObject({
        id: 'other',
        name: 'web_search',
        scheduling: 'WHEN_IDLE',
        response: { output: { status: 'succeeded', result: { results: [{ title: 'Result' }] } } },
      });
      const sessionId = runtime.store.events(0)[0]!.sessionId;
      if (interruption === 'generation change') runtime.store.connect(sessionId, 'provider');
      else provider.emit({ toolCallCancellation: { ids: ['waiting', 'running'] } });
      finish(Response.json({ results: [] }));
      expect(runtime.store.calls(sessionId).map(({ state }) => state)).toEqual([
        'denied',
        'cancelled',
        'succeeded',
        'unknown',
      ]);
      expect([...queries].sort()).toEqual(['result', 'running']);
      expect(
        provider.frames
          .flatMap((frame) => frame.toolResponse?.functionResponses ?? [])
          .map(({ id }) => id),
      ).toEqual(['deny', 'other']);
      expect(runtime.store.events(0).filter((event) => event.type === 'tool.running')).toHaveLength(
        2,
      );
    } finally {
      s.close();
    }
  });
}

test('native shell and read calls stay ordered across packets and report shell outcomes', async () => {
  const s = fixture(automatic + '\n[profile.tools]\ntimeout_ms=1000\n');
  const { provider, runtime } = s;
  const shell = (id: string, command: string): GeminiFunctionCall => ({
    id,
    name: 'bash',
    args: { command },
  });
  try {
    await s.audio();
    const sessionId = runtime.store.events(0)[0]!.sessionId;
    const entered = Promise.withResolvers<void>();
    const unsubscribe = runtime.store.subscribe((event) => {
      if (event.type === 'tool.running') entered.resolve();
    });
    const read = provider.result('read');
    const last = provider.result('last');
    provider.call(
      shell('first', 'until test -f continue; do sleep 0.01; done; printf first > ordered'),
      shell('second', 'printf second >> ordered'),
      { id: 'read', name: 'read', args: { path: 'ordered', offset: 0, limit: 128 } },
    );
    provider.call(shell('last', 'printf last >> ordered'));
    await entered.promise;
    unsubscribe();
    expect(runtime.store.calls(sessionId)).toMatchObject([
      { data: { providerCallId: 'first' }, state: 'running' },
      { data: { providerCallId: 'second' }, state: 'requested' },
      { data: { providerCallId: 'read' }, state: 'requested' },
      { data: { providerCallId: 'last' }, state: 'requested' },
    ]);
    writeFileSync(join(s.root, 'continue'), '');
    expect((await read).response.output).toMatchObject({
      status: 'succeeded',
      result: { text: 'firstsecond' },
    });
    expect((await last).response.output.status).toBe('succeeded');
    expect(readFileSync(join(s.root, 'ordered'), 'utf8')).toBe('firstsecondlast');

    const failed = provider.result('shell-failed');
    const timedOut = provider.result('shell-timeout');
    const timedCall = shell('shell-timeout', 'printf started >> timed-effect; sleep 10');
    provider.call(shell('shell-failed', 'printf failed >&2; exit 7'));
    provider.call(timedCall);
    expect((await failed).response).toMatchObject({
      error: 'failed',
      output: { status: 'failed', result: { exitCode: 7, stderr: 'failed', timedOut: false } },
    });
    const timedResult = await timedOut;
    expect(timedResult.response).toMatchObject({
      error: 'unknown',
      output: { status: 'unknown', result: { timedOut: true } },
    });
    const replay = provider.result('shell-timeout');
    provider.call(timedCall);
    expect(await replay).toEqual(timedResult);
    expect(readFileSync(join(s.root, 'timed-effect'), 'utf8')).toBe('started');
    expect(runtime.store.calls(sessionId).slice(-2)).toMatchObject([
      { data: { providerCallId: 'shell-failed' }, state: 'failed' },
      { data: { providerCallId: 'shell-timeout' }, state: 'unknown' },
    ]);
  } finally {
    s.close();
  }
});

test('GoAway during a Gemini tool effect delivers the result after one fallback', async () => {
  const queries: string[] = [];
  let started!: () => void;
  let finish!: (value: Response) => void;
  const handlerStarted = new Promise<void>((resolve) => (started = resolve));
  const s = fixture(
    automatic +
      '\n[profile.recovery]\nrenewalMinSeconds = 1\n[profile.tools.search]\nprovider="searxng"\nbase_url="http://127.0.0.1:8080"',
    undefined,
    {
      searchHttp(url) {
        const query = new URL(url).searchParams.get('q')!;
        queries.push(query);
        if (query === 'running') {
          started();
          return new Promise((resolve) => (finish = resolve));
        }
        return Promise.resolve(Response.json({ results: [] }));
      },
    },
  );
  const { provider, runtime, time } = s;
  try {
    await s.audio();
    const id = runtime.store.events(0)[0]!.sessionId;
    const gen = runtime.store.snapshot(id).session.providerGen;
    const ready = new Promise<void>((resolve) => {
      const unsubscribe = runtime.store.subscribe((event) => {
        if (event.type !== 'live.ready' || event.providerGen !== gen + 1) return;
        unsubscribe();
        resolve();
      });
    });
    provider.emit({ sessionResumptionUpdate: { resumable: true, newHandle: 'idle' } });
    provider.emit({ serverContent: { inputTranscription: { text: 'Suchen und merken.' } } });
    const running = { id: 'running', name: 'web_search', args: { query: 'running', count: null } };
    provider.call(running, running);
    await handlerStarted;
    provider.emit({ goAway: { timeLeft: '10s' } });
    time.advance(7999);
    expect(provider.frames.filter((frame) => frame.setup)).toHaveLength(1);
    await Bun.sleep(1050);
    time.advance(251);
    await ready;
    const delivered = Promise.withResolvers<void>();
    const stop = runtime.store.subscribe(({ type }) => {
      if (type !== 'conversation.transcript') return;
      stop();
      delivered.resolve();
    });
    finish(Response.json({ results: [] }));
    await delivered.promise;
    const fresh = provider.result('fresh');
    provider.call({ id: 'fresh', name: 'web_search', args: { query: 'fresh', count: null } });
    expect(await fresh).toMatchObject({ response: { output: { status: 'succeeded' } } });
    expect(queries).toEqual(['running', 'fresh']);
    expect(runtime.store.calls(id).map(({ state }) => state)).toEqual(['succeeded', 'succeeded']);
    expect(runtime.store.messages(id)).toHaveLength(1);
    const setups = provider.frames.filter((frame) => frame.setup);
    expect(setups).toMatchObject([
      { setup: { sessionResumption: {} } },
      { setup: { sessionResumption: {} } },
    ]);
    const afterFallback = provider.frames.slice(provider.frames.indexOf(setups[1]!) + 1);
    const restored = afterFallback.filter((frame) => frame.clientContent);
    expect(restored).toMatchObject([{ clientContent: { turnComplete: false } }]);
    expect(JSON.stringify(restored[0])).toContain('Suchen und merken.');
    expect(
      afterFallback
        .flatMap((frame) => frame.toolResponse?.functionResponses ?? [])
        .map(({ id }) => id),
    ).toEqual(['fresh']);
    const events = runtime.store.events(0);
    expect(events.filter((event) => event.type === 'live.closed')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'connection.provider')).toHaveLength(2);
    expect(events.find((event) => event.type === 'live.transportRenewed')?.data).toMatchObject({
      phase: 'failed',
      reason: 'go_away',
      failure: 'unsafe_boundary',
    });
  } finally {
    s.close();
  }
});

class ApprovalAgent extends FakeAgent {
  private listener: ((event: AgentEvent) => void) | undefined;
  readonly answers: RequestAnswer[] = [];

  override subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listener = listener;
    return () => (this.listener = undefined);
  }

  override answerRequest(answer: RequestAnswer): Promise<void> {
    this.answers.push(answer);
    return Promise.resolve();
  }

  ask(agentId: AgentId, request: PendingInput & { taskId: TaskId }): void {
    this.listener?.({ type: 'request', taskId: request.taskId, agentId, backendGen: 1, request });
  }
}

test('native approval is sent at the boundary, stays uncertain and forwards the exact answer to the agent', async () => {
  let agent!: ApprovalAgent;
  let agentId!: AgentId;
  const s = fixture('\n[profile.agents.worker]\nbackend="approval-fixture"\n', undefined, {
    agents: {
      backends: new Map([
        [
          'approval-fixture',
          ({ id }) => {
            agentId = id;
            agent = new ApprovalAgent(id);
            return { backend: agent, connect: () => Promise.resolve() };
          },
        ],
      ]),
    },
  });
  const { provider, runtime, time } = s;
  const call = (id: string, name: string, args: JsonValue) => {
    const output = provider.result(id);
    provider.call({ id, name, args });
    return output;
  };
  try {
    await s.audio();
    const submitted = await call('submit', 'agent_submit', {
      agent: 'worker',
      prompt: 'Run the suite',
      idempotency_key: 'one',
    });
    const { taskId } = submitted.response.output.result as { taskId: TaskId };
    expect(taskId).toBeDefined();
    for (let i = 0; i < 20 && (await runtime.agents.status(taskId)).state !== 'accepted'; i++)
      await Bun.sleep(5);
    expect((await runtime.agents.status(taskId)).state).toBe('accepted');
    provider.emit({ serverContent: { outputTranscription: { text: 'I will ask.' } } });
    const request = {
      requestId: parseId('req', 'req_' + '1'.repeat(26)),
      taskId,
      correlationId: 'approval',
      source: 'worker',
      kind: 'permission',
      question: 'May I run the suite?',
      approval: { action: 'execute', target: 'bun test', context: s.root },
      details: { command: 'bun test' },
      options: [{ id: 'allow', kind: 'allow_once', label: 'Allow once' }],
    } as const;
    agent.ask(agentId, { ...request, options: [...request.options] });
    time.advance(0);
    expect(provider.frames.filter((frame) => frame.clientContent)).toMatchObject([
      { clientContent: { turnComplete: false } },
    ]);

    provider.emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
    time.advance(0);
    const spoken = provider.frames.filter((frame) => frame.clientContent?.turnComplete);
    expect(spoken).toHaveLength(1);
    expect(JSON.stringify(spoken)).toContain(request.question);
    expect(JSON.stringify(spoken)).toContain(request.requestId);
    expect(JSON.stringify(spoken)).toContain(request.approval.target);
    const sessionId = runtime.store.events(0)[0]!.sessionId;
    const attempts = runtime.store.records(sessionId).filter(({ id }) => id.startsWith('att_'));
    // The transport send is the model's acceptance for a provider without acknowledgements.
    expect(attempts).toMatchObject([{ state: 'pending', data: { accepted: true } }]);
    expect(runtime.inputs.list()).toMatchObject([{ requestId: request.requestId }]);
    expect(runtime.store.events(0).some(({ type }) => type === 'live.injectAck')).toBe(false);

    expect(
      (await call('status', 'agent_status', { task_id: taskId })).response.output.result,
    ).toMatchObject({ requests: [{ requestId: request.requestId, approval: request.approval }] });
    expect(
      (await call('tasks', 'agent_tasks', { offset: null })).response.output.result,
    ).toMatchObject({ tasks: [{ taskId, requests: [{ requestId: request.requestId }] }] });
    expect(
      (
        await call('answer', 'request_answer', {
          request_id: request.requestId,
          outcome: 'answered',
          option_id: 'allow',
          scope: 'task',
          text: null,
          content_json: null,
        })
      ).response.output.status,
    ).toBe('succeeded');
    expect(agent.answers).toEqual([
      {
        requestId: request.requestId,
        outcome: 'answered',
        optionId: 'allow',
        scope: 'task',
      },
    ]);
    expect(runtime.inputs.list()).toEqual([]);
  } finally {
    s.close();
  }
});

test('Gemini sends a single native pending response and later delivers the actual result', async () => {
  const s = fixture('');
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<JsonValue>();
  try {
    await s.audio();
    s.runtime.tools.register(definition('slow_tool', 'Slow tool', {}), () => {
      started.resolve();
      return finish.promise;
    });
    const output = s.provider.result('slow');
    const call = { id: 'slow', name: 'slow_tool', args: {} };
    s.provider.call(call);
    await started.promise;
    s.time.advance(2000);
    expect(
      s.provider.frames.some(
        ({ realtimeInput }) => realtimeInput?.text === 'Ich warte noch auf das Werkzeug.',
      ),
    ).toBe(true);
    s.time.advance(10000);
    expect(await output).toMatchObject({
      id: 'slow',
      scheduling: 'WHEN_IDLE',
      response: { output: { status: 'pending' } },
    });
    expect((await output).response.error).toBeUndefined();
    const done = Promise.withResolvers<void>();
    const stop = s.runtime.store.subscribe(({ type }) => {
      if (type === 'conversation.transcript') done.resolve();
    });
    finish.resolve('tool finished');
    await done.promise;
    stop();
    s.provider.call(call);
    s.provider.emit({ serverContent: { turnComplete: true } });
    s.time.advance(1000);
    expect(
      s.provider.frames.flatMap(({ toolResponse }) => toolResponse?.functionResponses ?? []),
    ).toHaveLength(1);
    expect(
      s.provider.frames.filter(({ clientContent }) =>
        JSON.stringify(clientContent)?.includes('tool finished'),
      ),
    ).toHaveLength(1);
  } finally {
    s.close();
  }
});
