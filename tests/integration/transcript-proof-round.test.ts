import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { JsonValue, UserTranscriptProof } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const approval = 'Yes, post it.';
const bridge = 'I will pass that on.';

test('calls of one round after a spoken bridge all carry the last user words', async () => {
  const config = workspace(
    `[profile]
prompt="Test transcript proof."
[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="test"
transport="websocket"
responsesModel="test"
`,
  );
  const requests: { name: string; _meta?: { 'ovh/userTranscript': UserTranscriptProof } }[] = [];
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
url="${remote.url}"`,
  );
  const token = createToken(config, 'transcript-checker', false, true);
  const peer = provider();
  const runtime = start(config, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  const id = runtime.messages.ports.sessionId;
  await runtime.mcp.discover('fixture');
  await client(runtime.url, cleanup);

  peer.receive({ type: 'session.input_transcript.delta', delta: 'Older request.' });
  peer.receive({
    type: 'session.output_transcript.delta',
    delta: 'Here you go.',
    response_id: 'response_answer',
  });
  peer.receive({ type: 'session.input_transcript.delta', delta: approval });
  peer.receive({
    type: 'session.output_transcript.delta',
    delta: bridge,
    response_id: 'response_bridge',
  });
  const results = ['first', 'second'].map((call) => peer.result(call));
  const call = (callId: string, args: JsonValue) =>
    peer.event({
      type: 'response.output_item.done',
      response_id: 'response_round',
      item: {
        type: 'function_call',
        call_id: callId,
        name: 'fixture__echo',
        arguments: JSON.stringify(args),
      },
    });
  call('first', { text: 'one' });
  await runtime.mcp.discover('fixture');
  call('second', { text: 'two' });
  peer.event({ type: 'response.completed', response: { id: 'response_round' } });
  await Promise.all(results);

  expect(requests).toHaveLength(2);
  const proofs = requests.map((request) => request._meta!['ovh/userTranscript']);
  const history = runtime.store.conversations.history(id);
  const spoken = history.find(({ text }) => text === approval)!;
  const answer = history.find(({ text }) => text === 'Here you go.')!;
  for (const proof of proofs) {
    expect(proof).toMatchObject({
      sessionId: id,
      sinceSequence: answer.sequence,
      none: false,
      entries: [{ id: String(spoken.sequence), sequence: spoken.sequence, text: approval }],
    });
  }
  expect(proofs[1]!.callId).not.toBe(proofs[0]!.callId);
  for (const proof of proofs) {
    const response = await fetch(
      new URL(`v1/sessions/${id}/transcript?callId=${proof.callId}`, runtime.url),
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      proof: { entries: [{ sequence: spoken.sequence, role: 'user', text: approval }] },
    });
  }
});
