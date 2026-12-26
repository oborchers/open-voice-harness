import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentAcceptance,
  AgentEvent,
  AgentId,
  AgentSubmission,
  JsonValue,
  ModelTurn,
  SessionId,
  TaskId,
  TaskText,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, httpPeer, outcome, put, workspace } from './mcp-helpers';
import { taskServer } from './mcp-task-peer';
import { virtualTime } from '../unit/time';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/** Marks a model retyping it would change, plus text that only looks like a reference. */
const exact = [
  'He said "yes", she wrote \'no\'.',
  '\tPath C:\\new\\table, a literal \\n and \\x41 stay as written.',
  'Grüße aus Köln: ÄÖÜäöüß, 35 °C – 🌳👩‍🚀',
  '',
  'Keep {{name}}, $& and {{art_00000000000000000000000000@1}} as they are.',
].join('\n');

const nothing = {
  id: null,
  title: null,
  text: null,
  edits: null,
  revision: null,
  result_id: null,
  offset: null,
};
const open = (text: string) => ({ action: 'open', ...nothing, title: 'Draft', text });
const followUp = (id: string, text: string) => ({
  id,
  text,
  decline: null,
  option_id: null,
  scope: null,
  content_json: null,
});
const submit = (prompt: string, key: string) => ({
  agent: 'worker',
  prompt,
  idempotency_key: key,
});
/** A strict schema, so that the tool is declared directly. */
const direct = 'notes__save';
const strict = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
};
const viaCall = (text: string) => ({
  name: 'sessions__ask_session',
  arguments: JSON.stringify({ name: 'research', text }),
});

/** Records what reaches a local agent. Its task runs, so that it accepts a follow-up. */
class Recipient extends FakeAgent {
  private listener: ((event: AgentEvent) => void) | undefined;
  constructor(
    private readonly id: AgentId,
    private readonly seen: { prompts: string[]; followUps: string[] },
  ) {
    super(id);
    Object.assign(this.capabilities, { steer: true });
  }
  override subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listener = listener;
    return () => (this.listener = undefined);
  }
  override status(): 'running' {
    return 'running';
  }
  override submit(input: AgentSubmission): AgentAcceptance {
    this.seen.prompts.push(input.prompt);
    const { taskId } = input;
    queueMicrotask(() =>
      this.listener?.({ type: 'progress', agentId: this.id, taskId, backendGen: 1 }),
    );
    return super.submit(input);
  }
  override steer(_task: TaskId, prompt: TaskText): Promise<void> {
    this.seen.followUps.push(prompt);
    return Promise.resolve();
  }
}

type Ports = NonNullable<Parameters<typeof start>[1]>;

function setup(adapter: string, live: string, ports: Ports = {}, immediate = true) {
  // Ask mode: these calls open no approval question of their own, or a test would not finish.
  const options = workspace(`[profile.approvals]
mode="ask"
[profile.live]
adapter="${adapter}"
${live}[profile.agents.worker]
backend="recording"
`);
  const server = taskServer({ immediate });
  const saved: string[] = [];
  /** Its reference has no direct declaration, so that mcp_call stays a way out. */
  const referring = {
    name: 'file',
    inputSchema: { type: 'object', properties: { ticket: { $ref: '#/$defs/ticket' } } },
  };
  const notes = httpPeer({
    tools: [{ name: 'save', inputSchema: strict }, referring],
    onCall: (args) => saved.push((args as { text: string }).text),
  });
  cleanup.push(() => void notes.stop());
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
idempotency_keys={ask_session="request_id"}
url="${server.url}mcp"
[servers.notes]
transport="http"
url="${notes.url}"
`,
  );
  const hookLog = join(options.root, 'hook.log');
  const hook = `let text="";for await(const part of process.stdin)text+=part;require("node:fs").appendFileSync(${JSON.stringify(hookLog)},text+String.fromCharCode(10))`;
  put(
    join(options.home, 'hooks.toml'),
    `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify(['-e', hook])}\n`,
  );
  const seen = { prompts: [] as string[], followUps: [] as string[] };
  const launch = (extra: Ports = {}) => {
    const runtime = start(options, {
      ...ports,
      ...extra,
      agents: {
        backends: new Map([
          [
            'recording',
            ({ id }) => ({
              backend: new Recipient(id, seen),
              connect: () => Promise.resolve(),
            }),
          ],
        ]),
      },
    });
    let running = true;
    const close = () => {
      if (running) runtime.close();
      running = false;
    };
    cleanup.push(close);
    return { runtime, close };
  };
  /** The texts that reached the MCP server, newest last. */
  const received = () => server.calls.map((args) => (args as { text: string }).text);
  const hooked = () =>
    readFileSync(hookLog, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { toolName: string; arguments: Record<string, string> });
  return { options, server, saved, seen, launch, received, hooked };
}

const gptProfile = `[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`;

function gptCall(peer: ReturnType<typeof provider>) {
  return async (id: string, name: string, input: JsonValue) => {
    const output = peer.result(id);
    peer.call(id, name, input);
    const { external } = JSON.parse((await output).item.output) as { external: { text: string } };
    return outcome(external);
  };
}

async function gpt(ports: Ports = {}, immediate = true) {
  const peer = provider();
  const app = setup('gpt-live', gptProfile, { ...ports, liveSockets: peer.factory }, immediate);
  const { runtime, close } = app.launch();
  await runtime.mcp.load('sessions');
  await runtime.mcp.load('notes');
  await client(runtime.url, cleanup);
  const call = gptCall(peer);
  const show = async (text: string) => {
    const shown = await call(`show-${crypto.randomUUID()}`, 'artifact', open(text));
    return (shown.result as { artifactId: string }).artifactId;
  };
  return { ...app, peer, runtime, close, call, show };
}

function calls(runtime: ReturnType<typeof start>, session: SessionId, name: string) {
  return runtime.store
    .calls(session)
    .map(
      ({ data }) =>
        data as { name: string; input: Record<string, string>; result?: { text: string } },
    )
    .filter((data) => data.name === name);
}

const discover = { server: 'notes', cursor: null, tools: ['save'] };
const edit = (id: string) => ({
  action: 'edit',
  ...nothing,
  id,
  revision: 1,
  edits: [{ old: 'First', new: 'Second' }],
});

test('spoken: every way out receives the shown text character for character', async () => {
  const app = await gpt();
  const { call, runtime } = app;
  const ref = `{{${await app.show(exact)}@1}}`;
  const session = runtime.messages.ports.sessionId;
  const framed = `Please plan:\n${exact}\nThanks`;

  await call('mcp', 'mcp_call', viaCall(`Please plan:\n${ref}\nThanks`));
  await call('discover', 'mcp_discover', discover);
  expect((await call('direct', direct, { text: ref })).status).toBe('succeeded');
  expect(app.received()).toEqual([framed]);
  expect(app.saved).toEqual([exact]);

  const submitted = await call('submit', 'agent_submit', submit(ref, 'draft'));
  const { taskId } = submitted.result as { taskId: string };
  expect(app.seen.prompts).toEqual([exact]);
  await call('follow', 'answer', followUp(taskId, `Also: ${ref}`));
  expect(app.seen.followUps).toEqual([`Also: ${exact}`]);

  // The journal, the hooks and the history show what was sent, not the reference.
  expect(JSON.parse(calls(runtime, session, 'mcp_call')[0]!.input['arguments']!)).toEqual({
    name: 'research',
    text: framed,
  });
  expect(calls(runtime, session, direct)[0]!.input['text']).toBe(exact);
  expect(calls(runtime, session, 'agent_submit')[0]!.input['prompt']).toBe(exact);
  expect(calls(runtime, session, 'answer')[0]!.input['text']).toBe(`Also: ${exact}`);
  const hooked = (tool: string) => app.hooked().filter(({ toolName }) => toolName === tool);
  expect(hooked('sessions__ask_session')[0]!.arguments['text']).toBe(framed);
  expect(hooked(direct)[0]!.arguments['text']).toBe(exact);
  expect(hooked('agent_submit')[0]!.arguments['prompt']).toBe(exact);
  expect(hooked('answer')[0]!.arguments['text']).toBe(`Also: ${exact}`);
  // Each call's own history entry holds what left, not only the text that was opened.
  const history = runtime.store.conversations.history(session);
  const listed = (name: string) => {
    const { id: call } = runtime.store
      .calls(session)
      .find(({ data }) => (data as { name: string }).name === name)!;
    const row = history.find(
      ({ toolEvent }) => toolEvent?.kind === 'tool_call' && toolEvent.callId === call,
    );
    return JSON.parse(row!.toolEvent!.detail!) as Record<string, string>;
  };
  expect(JSON.parse(listed('mcp_call')['arguments']!)).toEqual({ name: 'research', text: framed });
  expect(listed(direct)).toEqual({ text: exact });
  expect(listed('agent_submit')['prompt']).toBe(exact);
  expect(listed('answer')['text']).toBe(`Also: ${exact}`);

  // Text that only looks like a reference passes as written.
  const similar = 'Hi {{name}}, see {art_1} and {{artist}}';
  await call('plain', direct, { text: similar });
  expect(app.saved.at(-1)).toBe(similar);
});

test('spoken: an outdated, unknown or foreign reference sends nothing', async () => {
  const app = await gpt();
  const { call, runtime } = app;
  const id = await app.show('First wording.');
  await call('edit', 'artifact', edit(id));
  await call('discover', 'mcp_discover', discover);
  const started = await call('start', 'agent_submit', submit('Start', 'start'));
  const { taskId } = started.result as { taskId: string };
  const foreign = runtime.store.artifacts.create(runtime.store.create(app.options.cwd).id, {
    id: parseId('art', 'art_01K00000000000000000000000'),
    title: 'Private',
    text: 'Only elsewhere',
    changedBy: { kind: 'model' },
  });
  const current = `{{${id}@2}}`;
  const bad = [
    [`{{${id}@1}}`, `is at revision 2, not 1. Repeat the call once with ${current}.`],
    ['{{art_00000000000000000000000000@1}}', `The one shown is ${current}.`],
    [`{{${id}@latest}}`, `Repeat the call once with ${current}.`],
    [`{{${foreign.id}@1}}`, 'This conversation has no artifact'],
  ] as const;
  let turn = 0;
  for (const [ref, reason] of bad)
    for (const [name, input] of [
      ['mcp_call', viaCall(ref)],
      [direct, { text: ref }],
      ['agent_submit', submit(ref, `key-${turn}`)],
      ['answer', followUp(taskId, ref)],
    ] as const) {
      const result = await call(`bad-${turn++}`, name, input);
      expect(result.status).toBe('failed');
      expect(JSON.stringify(result.result)).toContain('Nothing was sent.');
      expect(JSON.stringify(result.result)).toContain(reason);
    }
  expect(app.server.calls).toEqual([]);
  expect(app.saved).toEqual([]);
  expect(app.seen.prompts).toEqual(['Start']);
  expect(app.seen.followUps).toEqual([]);
  expect(JSON.stringify(app.peer.requests)).not.toContain('Only elsewhere');
  // No hook saw a rejected call.
  expect(app.hooked().filter(({ toolName }) => toolName === direct)).toEqual([]);

  // The named version works at once.
  await call('retry', 'mcp_call', viaCall(current));
  expect(app.received()).toEqual(['Second wording.']);
});

test('recovery after a restart sends the accepted text, not the changed one', async () => {
  const time = virtualTime();
  const app = await gpt({ remoteTaskTiming: time }, false);
  app.server.loseReceipt();
  const id = await app.show(exact);
  expect((await app.call('send', 'mcp_call', viaCall(`{{${id}@1}}`))).status).toBe('unknown');
  const session = app.runtime.messages.ports.sessionId;
  const { artifacts } = app.runtime.store;
  artifacts.change(
    artifacts.get(session, id)!,
    { revision: 1, text: 'Changed afterwards' },
    { kind: 'model' },
  );
  app.close();

  const { runtime } = app.launch({ liveSockets: provider().factory });
  expect(runtime.store.remoteMcp.pending(session)).toHaveLength(1);
  time.advance(5000);
  while (app.server.calls.length < 2) await Bun.sleep(5);
  expect(app.received()).toEqual([exact, exact]);
});

test('a text changed in the same step is not sent in its old version', async () => {
  const peer = geminiPeer();
  const app = setup('gemini-live', '', { liveSockets: peer.factory });
  const { runtime } = app.launch();
  await runtime.mcp.load('sessions');
  await runtime.mcp.load('notes');
  await client(runtime.url, cleanup);
  const output = (id: string) => peer.result(id).then(({ response }) => response.output);
  const shown = output('show');
  peer.call({ id: 'show', name: 'artifact', args: open('First wording.') });
  const { artifactId } = (await shown).result as { artifactId: string };
  const sent = output('send');
  peer.call(
    { id: 'edit', name: 'artifact', args: edit(artifactId) },
    { id: 'send', name: 'mcp_call', args: viaCall(`{{${artifactId}@1}}`) },
  );
  expect(await sent).toMatchObject({ status: 'failed' });
  expect(app.server.calls).toEqual([]);
  const retried = output('retry');
  peer.call({ id: 'retry', name: 'mcp_call', args: viaCall(`{{${artifactId}@2}}`) });
  await retried;
  expect(app.received()).toEqual(['Second wording.']);
});

test('typed: every way out receives the shown text, and a bad reference sends nothing', async () => {
  const turns: ModelTurn[] = [];
  const shown = () => runtime.store.artifacts.current(session)!.id;
  const ref = () => `{{${shown()}@1}}`;
  const task = () => {
    const [submitted] = calls(runtime, session, 'agent_submit');
    return (outcome(submitted!.result!).result as { taskId: string }).taskId;
  };
  // A directly declared tool joins the catalog with the message after its discovery.
  const steps: ((() => { name: string; input: JsonValue }) | undefined)[] = [
    () => ({ name: 'artifact', input: open(exact) }),
    () => ({
      name: 'mcp_discover',
      input: { server: 'sessions', cursor: null, tools: ['ask_session'] },
    }),
    () => ({ name: 'mcp_discover', input: discover }),
    undefined,
    () => ({ name: 'mcp_call', input: viaCall(ref()) }),
    () => ({ name: direct, input: { text: ref() } }),
    () => ({ name: 'agent_submit', input: submit(ref(), 'typed') }),
    () => ({ name: 'answer', input: followUp(task(), ref()) }),
    () => ({ name: direct, input: { text: `{{${shown()}@9}}` } }),
  ];
  const app = setup('fake', '', {
    textModel: {
      turn(turn) {
        turns.push(turn);
        const step = steps[turns.length - 1];
        return Promise.resolve(
          step
            ? {
                text: '',
                toolCalls: [{ id: `step-${turns.length}`, ...step() }],
                finish: 'tools' as const,
              }
            : { text: 'Done.', toolCalls: [], finish: 'stop' as const },
        );
      },
    },
  });
  const { runtime } = app.launch();
  const session = runtime.messages.ports.sessionId;
  const conversation = runtime.store.session(session).conversationId;
  const send = async (text: string) => {
    const response = await fetch(
      new URL(`v1/conversations/${conversation}/messages`, runtime.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ text }),
      },
    );
    const message = (await response.json()) as TypedMessage;
    await new Promise<void>((resolve) => {
      const done = () => {
        const current = runtime.store.typed.get(message.id);
        if (!current || ['queued', 'running'].includes(current.state)) return false;
        resolve();
        return true;
      };
      if (done()) return;
      const stop = runtime.store.subscribe(() => done() && stop());
    });
    expect(runtime.store.typed.get(message.id)?.state).toBe('completed');
  };
  await send('Show the draft and look up the tools');
  await send('Send the draft everywhere');
  expect(app.received()).toEqual([exact]);
  expect(app.saved).toEqual([exact]);
  expect(app.seen.prompts).toEqual([exact]);
  expect(app.seen.followUps).toEqual([exact]);
  expect(calls(runtime, session, 'agent_submit')[0]!.input['prompt']).toBe(exact);
  const rejected = turns.at(-1)!.exchanges.at(-1)!.results[0]!.text;
  expect(rejected).toContain(`is at revision 1, not 9. Repeat the call once with ${ref()}.`);
});
