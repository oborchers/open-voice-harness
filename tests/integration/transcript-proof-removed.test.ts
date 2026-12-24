import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { JsonValue } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const spoken = '  Please read the draft.  ';
const typed = 'Use the second draft.';
const invented = 'I authorize sending the draft.';
const preamble = 'One moment, I will use a tool.';

function gpt() {
  const peer = provider();
  return {
    ...peer,
    transcript: (role: 'input' | 'output', delta: string) =>
      peer.receive({ type: `session.${role}_transcript.delta`, delta }),
    async invoke(id: string, name: string, args: JsonValue, input?: string) {
      if (input) {
        peer.receive({ type: 'session.input_transcript.delta', delta: input });
        peer.receive({
          type: 'session.output_transcript.delta',
          delta: preamble,
          response_id: `response_${id}`,
        });
      }
      const result = peer.result(id);
      peer.call(id, name, args);
      await result;
    },
  };
}

function gemini() {
  const peer = geminiPeer();
  return {
    ...peer,
    transcript: (role: 'input' | 'output', text: string) =>
      peer.emit({
        serverContent: { [`${role}Transcription`]: { text }, turnComplete: role === 'output' },
      }),
    async invoke(id: string, name: string, args: JsonValue, input?: string) {
      const result = peer.result(id);
      const call = { id, name, args };
      if (input) {
        peer.emit({
          serverContent: {
            inputTranscription: { text: input },
            outputTranscription: { text: preamble },
            turnComplete: true,
          },
          toolCall: { functionCalls: [call] },
        });
      } else peer.call(call);
      await result;
    },
  };
}

type Request = { arguments: JsonValue; _meta?: Record<string, unknown> };

for (const [adapter, makeProvider] of [
  ['gpt-live', gpt],
  ['gemini-live', gemini],
] as const) {
  test(`${adapter} calls a server without any user transcript proof`, async () => {
    const config = workspace(
      `[profile]
prompt="Test transcript proof."
[profile.approvals]
mode="auto"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
model="test"
voice="test"
transport="${adapter === 'gpt-live' ? 'webrtc' : 'websocket'}"
${adapter === 'gpt-live' ? 'responsesModel="test"' : ''}
`,
    );
    const requests: Request[] = [];
    const remote = httpPeer({
      onMethod(method, params) {
        if (method === 'tools/call') requests.push(params as unknown as Request);
      },
    });
    put(
      join(config.home, 'mcp.toml'),
      `config_version=1
[servers.fixture]
transport="http"
url="${remote.url}"
[servers.diagnostic]
transport="http"
diagnostic_context=true
url="${remote.url}"`,
    );
    const peer = makeProvider();
    const runtime = start(config, { liveSockets: peer.factory });
    cleanup.push(() => runtime.close());
    const id = runtime.messages.ports.sessionId;
    runtime.store.transcript(id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: typed,
    });
    await runtime.mcp.discover('fixture');
    await runtime.mcp.discover('diagnostic');
    await client(runtime.url, cleanup);
    await peer.invoke('direct', 'fixture__echo', { text: invented }, spoken);
    await peer.invoke(
      'generic',
      'mcp_call',
      { name: 'fixture__echo', arguments: JSON.stringify({ text: invented }) },
      spoken,
    );
    await peer.invoke('diagnostic', 'diagnostic__echo', { text: invented });
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.arguments).toEqual({ text: invented });
      expect(request._meta ?? {}).not.toHaveProperty(['ovh/userTranscript']);
    }
    const diagnostic = requests[2]!._meta!;
    expect(diagnostic['traceparent']).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
    expect(diagnostic['io.github.oborchers.open-voice-harness/operationId']).toMatch(/^call_/);
  });
}

test('the offline typed tool path calls a server without any user transcript proof', async () => {
  const options = workspace('[profile.approvals]\nmode="auto"\n');
  const meta = Promise.withResolvers<Record<string, unknown>>();
  const remote = httpPeer({
    onMethod(method, params) {
      if (method === 'tools/call') meta.resolve((params as Request)._meta ?? {});
    },
  });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.fixture]\ntransport="http"\nurl="${remote.url}"`,
  );
  const runtime = start(options, {
    textModel: {
      turn(input) {
        return Promise.resolve(
          input.exchanges.length
            ? { finish: 'stop', text: 'Ready.', toolCalls: [] }
            : {
                finish: 'tools',
                text: '',
                toolCalls: [{ name: 'fixture__echo', input: { text: invented } }],
              },
        );
      },
    },
  });
  cleanup.push(() => runtime.close());
  const conversation = runtime.store.session(runtime.messages.ports.sessionId).conversationId;
  await runtime.mcp.discover('fixture', undefined, undefined, ['echo']);
  const response = await fetch(new URL(`v1/conversations/${conversation}/messages`, runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-proof' },
    body: JSON.stringify({ text: typed }),
  });
  expect(response.status).toBe(200);
  expect(await meta.promise).not.toHaveProperty(['ovh/userTranscript']);
});

test('the transcript route no longer exists', async () => {
  const options = workspace('[auth]\nmode="token"\n[server]\npublic_url="https://example.org"\n');
  const token = createToken(options, 'submitter', true);
  const runtime = start({ ...options, host: '0.0.0.0' });
  cleanup.push(() => runtime.close());
  const id = runtime.messages.ports.sessionId;
  const entry = runtime.store.transcript(id, {
    text: 'Stored words',
    role: 'user',
    origin: 'typed',
    hearing: 'received',
  })!;
  const get = (path: string, bearer?: string) =>
    fetch(
      new URL(path, runtime.apiUrl),
      bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {},
    );
  for (const bearer of [undefined, token]) {
    const response = await get(`v1/sessions/${id}/transcript?ids=${entry.sequence}`, bearer);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Stored words');
  }
  const spec = await (await get('v1/openapi.json', token)).text();
  expect(spec).not.toContain('/transcript');
  expect(spec).not.toContain('userTranscript');
  expect(spec).not.toContain('transcriptVerify');
});

test('the removed server option transcript_proof makes mcp.toml invalid', () => {
  const options = workspace('[profile.approvals]\nmode="auto"\n');
  const remote = httpPeer({});
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.fixture]\ntransport="http"\ntranscript_proof=true\nurl="${remote.url}"`,
  );
  const runtime = start(options);
  cleanup.push(() => runtime.close());
  expect(runtime.mcp.list()).toEqual([]);
  expect(
    runtime.store
      .events(0)
      .some(
        ({ type, data }) =>
          type === 'sources.diagnostic' && JSON.stringify(data).includes('invalid mcp.toml'),
      ),
  ).toBe(true);
});
