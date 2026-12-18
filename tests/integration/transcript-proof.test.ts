import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { JsonValue, UserTranscriptProof } from '@ovh/core/contracts';
import { createToken, listTokens, revokeToken, rotateToken } from '@ovh/server';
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

for (const [adapter, makeProvider] of [
  ['gpt-live', gpt],
  ['gemini-live', gemini],
] as const) {
  test(`${adapter} preserves the user proof when the same model response speaks before a tool call`, async () => {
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
transport="websocket"
${adapter === 'gpt-live' ? 'responsesModel="test"' : ''}
`,
    );
    const requests: {
      arguments: JsonValue;
      _meta?: { 'ovh/userTranscript': UserTranscriptProof };
    }[] = [];
    const remote = httpPeer({
      onMethod(method, params) {
        if (method === 'tools/call') requests.push(params as unknown as (typeof requests)[number]);
      },
    });
    put(
      join(config.home, 'mcp.toml'),
      `config_version=1
[servers.fixture]
transport="http"
transcript_proof=true
url="${remote.url}"
[servers.unconfigured]
transport="http"
url="${remote.url}"
[servers.diagnostic]
transport="http"
diagnostic_context=true
url="${remote.url}"`,
    );
    const token = createToken(config, 'transcript-checker', false, true);
    const peer = makeProvider();
    const runtime = start(config, { liveSockets: peer.factory });
    cleanup.push(() => runtime.close());
    const id = runtime.messages.ports.sessionId;
    runtime.store.transcript(id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'Previous call text',
    });
    await runtime.mcp.discover('fixture');
    await runtime.mcp.discover('unconfigured');
    await runtime.mcp.discover('diagnostic');
    await client(runtime.url, cleanup);
    await peer.invoke('fresh-call', 'fixture__echo', { text: invented });
    expect(requests[0]!._meta!['ovh/userTranscript']).toMatchObject({
      sessionId: id,
      sinceSequence: null,
      entries: [],
      none: true,
    });
    peer.transcript('input', 'Before the last model contribution');
    peer.transcript('output', 'Which draft?');
    const previous = runtime.store.conversations.history(id).at(-1)!;
    runtime.store.transcript(id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: typed,
    });
    await peer.invoke(
      'proof',
      'mcp_call',
      {
        name: 'fixture__echo',
        arguments: JSON.stringify({ text: invented }),
      },
      spoken,
    );
    const metadata = requests[1]!._meta!['ovh/userTranscript'];
    const history = runtime.store.conversations.history(id);
    const expected = history
      .filter(({ text }) => text === typed || text === spoken)
      .map(({ sequence, time, text }) => ({ id: String(sequence), sequence, time, text }));
    expect(expected).toHaveLength(2);
    expect(requests[1]!.arguments).toEqual({ text: invented });
    const { callId, requestedAt, ...window } = metadata;
    expect(callId).toMatch(/^call_/);
    expect(requestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(window).toEqual({
      sessionId: id,
      since: previous.time,
      sinceSequence: previous.sequence,
      entries: expected,
      none: false,
    });
    expect(metadata.entries.every(({ time }) => time <= metadata.requestedAt)).toBe(true);
    const params = new URLSearchParams({ ids: metadata.entries.map(({ id }) => id).join(',') });
    const url = new URL(`v1/sessions/${id}/transcript?${params}`, runtime.url);
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      entries: [
        { ...expected[0], role: 'typed' },
        { ...expected[1], role: 'user' },
      ],
    });

    await peer.invoke('opt-out', 'unconfigured__echo', { text: invented });
    expect(requests[2]!._meta?.['ovh/userTranscript']).toBeUndefined();
    peer.transcript('output', 'I have a tool result.');
    const boundary = runtime.store.conversations.history(id).at(-1)!;
    await peer.invoke('no-user', 'fixture__echo', { text: invented });
    expect(requests[3]!._meta!['ovh/userTranscript']).toMatchObject({
      sessionId: id,
      since: boundary.time,
      sinceSequence: boundary.sequence,
      entries: [],
      none: true,
    });
    const bearer = { headers: { Authorization: `Bearer ${token}` } };
    const lookup = (sessionId: string, callId: string) =>
      fetch(new URL(`v1/sessions/${sessionId}/transcript?callId=${callId}`, runtime.url), bearer);
    const recorded = await lookup(id, metadata.callId);
    expect(recorded.status).toBe(200);
    expect(await recorded.json()).toEqual({
      proof: {
        ...metadata,
        overflow: false,
        references: [],
        entries: [
          { ...expected[0], role: 'typed' },
          { ...expected[1], role: 'user' },
        ],
      },
    });
    const empty = requests[3]!._meta!['ovh/userTranscript'];
    expect(await (await lookup(id, empty.callId)).json()).toEqual({
      proof: { ...empty, overflow: false, references: [] },
    });
    const longText = 'ä'.repeat(2049);
    const longEntry = runtime.store.transcript(id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: longText,
    })!;
    await peer.invoke('overflow', 'fixture__echo', { text: invented });
    const overflow = requests[4]!._meta!['ovh/userTranscript'];
    expect(overflow).toMatchObject({
      none: false,
      overflow: true,
      entries: [],
      references: [{ id: String(longEntry.sequence), sequence: longEntry.sequence }],
    });
    expect(await (await lookup(id, overflow.callId)).json()).toEqual({ proof: overflow });
    await peer.invoke('diagnostic', 'diagnostic__echo', { text: invented });
    const diagnostic = requests.at(-1)!._meta as unknown as Record<string, unknown>;
    expect(diagnostic['traceparent']).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
    expect(diagnostic['io.github.oborchers.open-voice-harness/operationId']).toMatch(/^call_/);
    expect(diagnostic['io.github.oborchers.open-voice-harness/conversationId']).toBe(
      conversationId(id),
    );
    expect(requests[2]!._meta).not.toHaveProperty([
      'io.github.oborchers.open-voice-harness/conversationId',
    ]);
    expect(diagnostic).not.toHaveProperty(['ovh/userTranscript']);
    expect(
      await (
        await fetch(
          new URL(`v1/sessions/${id}/transcript?ids=${longEntry.sequence}`, runtime.url),
          bearer,
        )
      ).json(),
    ).toEqual({
      entries: [
        {
          id: String(longEntry.sequence),
          sequence: longEntry.sequence,
          time: longEntry.time,
          role: 'typed',
          text: longText,
        },
      ],
    });
    expect(
      (
        await fetch(
          new URL(
            `v1/sessions/${id}/transcript?callId=${metadata.callId}&ids=${longEntry.sequence}`,
            runtime.url,
          ),
          bearer,
        )
      ).status,
    ).toBe(400);
    expect((await lookup(id, 'call_00000000000000000000000000')).status).toBe(404);
    const other = runtime.store.create(config.cwd).id;
    expect((await lookup(other, metadata.callId)).status).toBe(404);
  });
}

test('the offline typed tool path supplies only typed user words to an opted-in server', async () => {
  const options = workspace('[profile.approvals]\nmode="auto"\n');
  const proof = Promise.withResolvers<UserTranscriptProof | undefined>();
  const remote = httpPeer({
    onMethod(method, params) {
      if (method === 'tools/call')
        proof.resolve(
          (params as { _meta?: { 'ovh/userTranscript'?: UserTranscriptProof } })._meta?.[
            'ovh/userTranscript'
          ],
        );
    },
  });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.fixture]\ntransport="http"\ntranscript_proof=true\nurl="${remote.url}"`,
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
  const id = runtime.messages.ports.sessionId;
  const conversation = runtime.store.session(id).conversationId;
  runtime.store.transcript(id, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    text: 'Old call words.',
  });
  await runtime.mcp.discover('fixture');
  const response = await fetch(new URL(`v1/conversations/${conversation}/messages`, runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-proof' },
    body: JSON.stringify({ text: typed }),
  });
  expect(response.status).toBe(200);
  expect(await proof.promise).toMatchObject({ none: false, entries: [{ text: typed }] });
});

test('transcript verification is read-only and requires the explicit local bearer grant', async () => {
  const options = workspace('[auth]\nmode="token"\n[server]\npublic_url="https://example.org"\n');
  const token = createToken(options, 'verifier', false, true);
  const ordinary = createToken(options, 'ordinary', true);
  const runtime = start({ ...options, host: '0.0.0.0' });
  cleanup.push(() => runtime.close());
  const id = runtime.messages.ports.sessionId;
  const other = runtime.store.create(options.cwd).id;
  const outside = runtime.store.create(join(options.cwd, 'other-folder')).id;
  const requested = runtime.store.transcript(id, {
    text: 'Requested model text',
    role: 'assistant',
    origin: 'voice',
    hearing: 'played',
  })!;
  const foreign = runtime.store.transcript(other, {
    text: 'Another conversation',
    role: 'user',
    origin: 'typed',
    hearing: 'received',
  })!;
  const unrequested = runtime.store.transcript(id, {
    text: 'Unrequested entry',
    role: 'agent',
    origin: 'agent',
    hearing: 'received',
  })!;
  const base = `v1/sessions/${id}/transcript`;
  const check = (path: string, bearer?: string, method = 'GET') =>
    fetch(new URL(path, runtime.apiUrl), {
      method,
      ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}),
    });
  expect((await check(`${base}?ids=${requested.sequence}`)).status).toBe(401);
  expect((await check(`${base}?ids=${requested.sequence}`, ordinary)).status).toBe(403);
  expect((await check(`${base}?ids=${requested.sequence}`, token, 'POST')).status).toBe(404);
  expect((await check(base, token)).status).toBe(400);
  expect((await check(`${base}?ids=NaN`, token)).status).toBe(400);
  expect(
    (await check(`${base}?ids=${Array<number>(65).fill(requested.sequence).join(',')}`, token))
      .status,
  ).toBe(400);
  const viaProxy = await fetch(new URL(`${base}?ids=${requested.sequence}`, runtime.apiUrl), {
    headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': '127.0.0.1' },
  });
  expect(viaProxy.status).toBe(403);
  expect(
    (await check(`v1/sessions/${outside}/transcript?ids=${requested.sequence}`, token)).status,
  ).toBe(404);
  const found = await check(`${base}?ids=${foreign.sequence},999999,${requested.sequence}`, token);
  expect(found.status).toBe(200);
  expect(found.headers.get('cache-control')).toBe('no-store');
  expect(await found.json()).toEqual({
    entries: [
      {
        id: String(requested.sequence),
        sequence: requested.sequence,
        time: requested.time,
        role: 'assistant',
      },
    ],
  });
  const localOnly = new URL(`${base}?ids=${requested.sequence}`, runtime.url);
  expect(
    (await fetch(localOnly, { headers: { Host: 'example.org', Authorization: `Bearer ${token}` } }))
      .status,
  ).toBe(404);
  const grant = listTokens(options).find(({ sender }) => sender === 'verifier')!;
  expect(grant).toMatchObject({ submit: false, transcriptVerify: true });
  const rotated = rotateToken(options, grant.id);
  const agentRoute = `${base}?ids=${unrequested.sequence}`;
  expect((await check(agentRoute, token)).status).toBe(401);
  const agentEntry = await check(agentRoute, rotated);
  expect(await agentEntry.json()).toEqual({
    entries: [
      {
        id: String(unrequested.sequence),
        sequence: unrequested.sequence,
        time: unrequested.time,
        role: 'agent',
      },
    ],
  });
  revokeToken(options, grant.id);
  expect((await check(agentRoute, rotated)).status).toBe(401);
});
