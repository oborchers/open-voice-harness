import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import type { ConversationSelection, JsonValue, MessageView } from '@ovh/core/contracts';
import { createToken, listTokens } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { rpc } from './mcp-helper';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';
import { report } from '../../packages/server/src/bootstrap/report';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const gpt = `[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
transport="websocket"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`;

function fixture(stall = false) {
  const options = workspace(gpt);
  const calls: JsonValue[] = [];
  const methods: { method: string; params: JsonValue | undefined }[] = [];
  const ref = { type: 'string', minLength: 1, maxLength: 128 };
  const gate = Promise.withResolvers<void>();
  const session = httpPeer({
    capabilities: { tools: {}, extensions: { 'io.modelcontextprotocol/tasks': {} } },
    onMethod: (method, params) => methods.push({ method, params }),
    tools: [
      {
        name: 'ask_session',
        description: 'Ask a session',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            text: { type: 'string' },
            ovh_ref: ref,
          },
          required: ['name', 'text'],
          additionalProperties: false,
        },
      },
      {
        name: 'ask_default',
        _meta: { 'open-voice-harness/reply-sender': 'research' },
        inputSchema: {
          type: 'object',
          properties: { question: { type: 'string' }, ovh_ref: ref },
          required: ['question'],
          additionalProperties: false,
        },
      },
    ],
    onCall: (args) => calls.push(args!),
    ...(stall ? { callGate: gate.promise } : {}),
    result: (name, args) => {
      if ((args as { name?: string })?.name === 'reject')
        return { isError: true, content: [{ type: 'text', text: 'Session unavailable.' }] };
      if (name === 'ask_default')
        return { content: [{ type: 'text', text: '{"ansage":"Question sent."}' }] };
      return {
        content: [],
        structuredContent: { ansage: 'Question sent.', reply_sender: 'research' },
      };
    },
  });
  cleanup.push(gate.resolve);
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.session]
transport="http"
url="${session.url}"${stall ? '\ntimeout_ms=500' : ''}`,
  );
  const auth = (name: string) => ({ Authorization: `Bearer ${createToken(options, name)}` });
  const reply = auth('research');
  const unrelated = auth('other');
  const alias = auth('research-alias');
  const bridge = auth('bridge');
  const bridgeId = listTokens(options).find(({ sender }) => sender === 'bridge')!.id;
  put(
    join(options.home, 'config.toml'),
    `config_version=1
[auth]
reply_bridge_token_id="${bridgeId}"
${gpt}`,
  );
  function launch() {
    const peer = provider();
    const runtime = start(options, { liveSockets: peer.factory });
    let active = true;
    const close = () => {
      if (active) runtime.close();
      active = false;
    };
    cleanup.push(close);
    return { peer, runtime, close };
  }
  return { ...launch(), options, launch, calls, reply, unrelated, bridge, alias, methods };
}

async function invoke(
  peer: ReturnType<typeof provider>,
  id: string,
  tool: string,
  input: JsonValue,
  status = 'succeeded',
) {
  const output = peer.result(id);
  peer.call(id, tool, input);
  const { item } = await output;
  const { external } = JSON.parse(item.output) as { external: { text: string } };
  const result = JSON.parse(external.text) as { status: string; result: JsonValue };
  const response = { id: `after_${id}` };
  peer.event({ type: 'response.created', response });
  peer.event({ type: 'response.completed', response });
  expect(result.status).toBe(status);
  return result.result;
}

test('a local database failure during a tool call is a report finding', async () => {
  const { peer, runtime, options, calls } = fixture();
  await runtime.mcp.discover('session');
  await client(runtime.url, cleanup);
  using db = new Database(join(options.home, 'state/runtime.sqlite'));
  db.exec('DROP TABLE session_questions');
  const log = spyOn(console, 'error').mockImplementation(() => {});
  cleanup.push(() => log.mockRestore());
  const failure = await invoke(
    peer,
    'question',
    'mcp_call',
    {
      name: 'session__ask_session',
      arguments: JSON.stringify({ name: 'research', text: 'Private question' }),
    },
    'failed',
  );
  expect(calls).toHaveLength(0);
  expect(failure).toEqual({
    status: 'failed',
    error: 'Open Voice Harness could not execute the tool. Check the runtime log.',
  });
  expect(log.mock.calls).toEqual([['OVH internal failure at tool.execution (schema)']]);
  const events = runtime.store.events(0);
  expect(events.find(({ type }) => type === 'runtime.failure')?.data).toEqual({
    category: 'internal',
    errorClass: 'schema',
    location: 'tool.execution',
  });
  expect(events.find(({ type }) => type === 'tool.failed')?.data).not.toHaveProperty('error');
  const result = report(options, runtime.store.events(0)[0]!.sessionId);
  expect(result.status).toBe('FAIL');
  expect(result.findings).toContainEqual(expect.objectContaining({ check: 'internal_error' }));
});

test('a provider function call sends a reference, and its session can reply through MCP', async () => {
  const { peer, runtime, calls, reply, unrelated, alias, methods } = fixture();
  await runtime.mcp.discover('session');
  await client(runtime.url, cleanup);
  const result = await invoke(peer, 'question', 'mcp_call', {
    name: 'session__ask_session',
    arguments: JSON.stringify({ name: 'research-alias', text: 'Which branch?' }),
  });
  expect(result).toMatchObject({ structuredContent: { ansage: 'Question sent.' } });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ name: 'research-alias', text: 'Which branch?' });
  expect(methods.map(({ method }) => method)).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/call',
  ]);
  expect(methods[0]?.params).toMatchObject({ capabilities: {} });
  expect(methods[0]?.params).not.toHaveProperty('capabilities.extensions');
  expect(methods.at(-1)?.params).not.toHaveProperty('task');
  const reference = (calls[0] as { ovh_ref: string }).ovh_ref;
  expect(reference).toMatch(/^[\w-]{1,128}$/);
  expect(await invoke(peer, 'pending', 'session_questions', { offset: null })).toEqual({
    questions: [{ reference, sender: 'research', question: 'Which branch?' }],
    nextOffset: null,
  });
  const args = { in_reply_to: reference, sender: 'research', text: 'Use main.', priority: 'pause' };
  const submit = (headers: Record<string, string>) =>
    rpc(runtime.url, 'tools/call', { name: 'notify', arguments: args }, true, headers);
  expect((await submit(unrelated)).error).toBeDefined();
  const aliasReply = await rpc(
    runtime.url,
    'tools/call',
    { name: 'notify', arguments: { ...args, sender: 'research-alias' } },
    true,
    alias,
  );
  expect(aliasReply.error).toBeDefined();
  const accepted = await submit(reply);
  expect(accepted.error).toBeUndefined();
  expect(accepted.result['resultType']).toBe('complete');
  expect(accepted.result['structuredContent']).toMatchObject({
    details: { sender: 'research', in_reply_to: reference },
  });
  const { message } = accepted.result['structuredContent'] as MessageView;
  const duplicate = await submit(reply);
  expect(duplicate.result['structuredContent']).toMatchObject({ message: { id: message.id } });
  expect(await invoke(peer, 'resolved', 'session_questions', { offset: 0 })).toEqual({
    questions: [],
    nextOffset: null,
  });
  expect(await invoke(peer, 'defer', 'message_defer', { msg_id: message.id })).toEqual({
    deferred: 1,
  });
  await Bun.sleep(750);
  const spoken = () =>
    peer.requests.filter(
      (request) =>
        request['type'] === 'session.commentary.append' &&
        JSON.stringify(request).includes('Use main.'),
    );
  expect(spoken()).toHaveLength(0);
  expect(await invoke(peer, 'resume', 'message_resume', {})).toEqual({ scheduled: 1 });
  await Bun.sleep(750);
  expect(spoken()).toHaveLength(1);
  expect(JSON.stringify(spoken()[0])).toContain('replyToQuestion');
  expect(JSON.stringify(spoken()[0])).toContain('Which branch?');
  expect(JSON.stringify(spoken()[0])).toContain('research');
});

test('only live calls are tracked, and an MCP rejection closes the question', async () => {
  const { peer, runtime, calls } = fixture();
  await runtime.mcp.discover('session');
  await client(runtime.url, cleanup);
  const args = { name: 'research', text: 'Which branch?' };
  expect(await runtime.mcp.invoke('session__ask_session', args)).toEqual({
    ansage: 'Question sent.',
    reply_sender: 'research',
  });
  expect(calls[0]).toEqual(args);
  await invoke(peer, 'rejected', 'session__ask_session', { ...args, name: 'reject' }, 'failed');
  const reference = (calls[1] as { ovh_ref: string }).ovh_ref;
  expect(reference).toMatch(/^[\w-]{1,128}$/);
  expect(runtime.store.sessionQuestions.get(reference)).toBeUndefined();
  expect(await invoke(peer, 'pending', 'session_questions', { offset: 0 })).toEqual({
    questions: [],
    nextOffset: null,
  });
});

test('a session question stays open when the MCP server receives it but the acknowledgement times out', async () => {
  const { peer, runtime, calls, reply } = fixture(true);
  await runtime.mcp.discover('session');
  await client(runtime.url, cleanup);
  const question = { name: 'research', text: 'Which branch?' };
  expect(await invoke(peer, 'unknown', 'session__ask_session', question, 'unknown')).toEqual({
    status: 'unknown',
    reason: 'idle_timeout',
  });
  const reference = (calls[0] as { ovh_ref: string }).ovh_ref;
  expect(await invoke(peer, 'pending', 'session_questions', { offset: 0 })).toEqual({
    questions: [{ reference, sender: 'research', question: question.text, delivery: 'unknown' }],
    nextOffset: null,
  });
  const accepted = await rpc(
    runtime.url,
    'tools/call',
    { name: 'notify', arguments: { in_reply_to: reference, text: 'Use main.', priority: 'pause' } },
    false,
    reply,
  );
  expect(accepted.result['structuredContent']).toMatchObject({
    details: { sender: 'research', in_reply_to: reference },
  });
});

test('a late bridge reply returns to its original conversation after restart', async () => {
  const { peer, runtime, calls, close, launch, bridge } = fixture();
  await runtime.mcp.discover('session');
  const { ws, closed } = await client(runtime.url, cleanup);
  const direct = 'session__ask_default';
  expect(runtime.tools.definitions().find(({ name }) => name === direct)?.parameters).toEqual({
    type: 'object',
    additionalProperties: false,
    required: ['question'],
    properties: { question: { type: 'string' } },
  });
  await invoke(peer, 'question', direct, { question: 'Which build?' });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ question: 'Which build?' });
  const reference = (calls[0] as { ovh_ref: string }).ovh_ref;
  expect(reference).toMatch(/^[\w-]{1,128}$/);
  const original = runtime.messages.ports.sessionId;
  const conv = original.replace(/^ses_/, 'conv_');
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  close();

  const next = launch();
  const created = await fetch(next.runtime.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'other-conversation' },
  });
  expect(created.status).toBe(200);
  const other = (await created.json()) as ConversationSelection;
  const notify = (sender: string, text = 'Use the debug build.') =>
    fetch(next.runtime.url + 'v1/messages/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bridge },
      body: JSON.stringify({ in_reply_to: reference, sender, text, priority: 'silent' }),
    });
  expect((await notify('wrong')).status).toBe(400);
  const reply = await notify('research');
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({
    message: { sessionId: original, state: 'queued' },
    details: { sender: 'research', in_reply_to: reference, priority: 'pause' },
  });
  expect((await notify('research', 'A different answer.')).status).toBe(409);
  expect(next.runtime.store.messages(other.conversation.sessionId)).toHaveLength(0);
  const conversation = await fetch(next.runtime.url + `v1/conversations/${conv}`);
  expect(JSON.stringify(await conversation.json())).toContain('Use the debug build.');
  expect(
    (
      await fetch(next.runtime.url + `v1/conversations/${conv}/resume`, {
        method: 'POST',
        headers: { 'Idempotency-Key': 'resume-original' },
      })
    ).status,
  ).toBe(200);
  await client(next.runtime.url, cleanup);
  await Bun.sleep(750);
  const spoken = next.peer.requests.filter(
    (request) =>
      request['type'] === 'session.commentary.append' &&
      JSON.stringify(request).includes('Use the debug build.'),
  );
  expect(spoken).toHaveLength(1);
  expect(JSON.stringify(spoken[0])).toContain('Which build?');
});
