import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  AgentId,
  JsonValue,
  LiveSocketEvents,
  PendingInput,
  RequestAnswer,
  TaskId,
} from '@ovh/core/contracts';
import { start } from '@ovh/server';
import { client } from './live-tool-helper';
import { virtualTime } from '../unit/time';

type FunctionCall = { id: string; name: string; args: JsonValue };
type FunctionResponse = {
  id: string;
  name: string;
  scheduling: string;
  response: { output: { status: string; result: JsonValue }; error?: string };
};
type Frame = {
  setup?: object;
  toolResponse?: { functionResponses: FunctionResponse[] };
  clientContent?: { turns: { parts: { text: string }[] }[]; turnComplete: boolean };
};

function peer() {
  let socket!: LiveSocketEvents;
  const frames: Frame[] = [];
  const outputs = new Map<string, (response: FunctionResponse) => void>();
  return {
    frames,
    factory: {
      open(events: LiveSocketEvents) {
        socket = events;
        queueMicrotask(() => events.open());
        return {
          close() {},
          send(raw: string) {
            const frame = JSON.parse(raw) as Frame;
            frames.push(frame);
            if (frame.setup) queueMicrotask(() => events.message('{"setupComplete":{}}'));
            for (const response of frame.toolResponse?.functionResponses ?? [])
              outputs.get(response.id)?.(response);
            return true;
          },
        };
      },
    },
    emit(value: object) {
      socket.message(JSON.stringify(value));
    },
    call(...functionCalls: FunctionCall[]) {
      socket.message(JSON.stringify({ toolCall: { functionCalls } }));
    },
    result: (id: string) => new Promise<FunctionResponse>((resolve) => outputs.set(id, resolve)),
  };
}

function fixture(
  extra: string,
  prepare?: (folder: string) => void,
  ports?: Parameters<typeof start>[1],
) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-tools-'));
  const cleanup: (() => void)[] = [];
  const time = virtualTime();
  const provider = peer();
  const profile = readFileSync('examples/gemini-experimental/profile.toml', 'utf8');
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

test('native search uses the effect gate and independently drops calls cancelled before and after handler start', async () => {
  const queries: string[] = [];
  let started!: () => void;
  let finish!: (value: Response) => void;
  const handlerStarted = new Promise<void>((resolve) => (started = resolve));
  const s = fixture(
    '\n[profile.tools.search]\nprovider="searxng"\nbase_url="http://127.0.0.1:8080"',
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
    const search = (id: string, query: string): FunctionCall => ({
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
    provider.emit({ toolCallCancellation: { ids: ['waiting', 'running'] } });
    finish(Response.json({ results: [] }));
    expect(await other).toMatchObject({
      id: 'other',
      name: 'web_search',
      scheduling: 'WHEN_IDLE',
      response: { output: { status: 'succeeded', result: { results: [{ title: 'Result' }] } } },
    });
    const sessionId = runtime.store.events(0)[0]!.sessionId;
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
    expect(provider.frames.some((frame) => frame.clientContent)).toBe(false);

    provider.emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
    time.advance(0);
    const spoken = provider.frames.filter((frame) => frame.clientContent?.turnComplete);
    expect(spoken).toHaveLength(1);
    expect(JSON.stringify(spoken)).toContain(request.question);
    expect(JSON.stringify(spoken)).toContain(request.requestId);
    expect(JSON.stringify(spoken)).toContain(request.approval.target);
    const sessionId = runtime.store.events(0)[0]!.sessionId;
    const attempts = runtime.store.records(sessionId).filter(({ id }) => id.startsWith('att_'));
    expect(attempts).toMatchObject([{ state: 'uncertain', data: { transportAccepted: true } }]);
    expect(attempts[0]?.data).not.toHaveProperty('accepted');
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
