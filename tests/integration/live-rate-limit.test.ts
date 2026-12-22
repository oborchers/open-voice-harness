import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { definition } from '@ovh/tools';
import { startTestRuntime as start } from '../fixtures/runtime';
import { virtualTime } from '../unit/time';
import { client, provider } from './live-tool-helper';
import { cleanup, put, workspace } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

const profile = `[profile]
prompt="Test"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="test-model"
transport="websocket"
[profile.dispatcher]
adapter="openai"
model="test-model"
api_key="env:OPENAI_API_KEY"
`;

async function call() {
  const opts = workspace(profile);
  put(join(opts.cwd, 'notes.txt'), 'synthetic state line\n'.repeat(60));
  const peer = provider();
  const time = virtualTime();
  const runtime = start(opts, { liveSockets: peer.factory, liveScheduler: time.scheduler });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const spoken = (type: string) =>
    peer.requests
      .filter((request) => request['type'] === type)
      .map((request) => String(request['content']))
      .join('');
  const run = async (id: string, name: string, input: Record<string, string | number>) => {
    const reply = peer.result(id);
    peer.call(id, name, input);
    return (JSON.parse((await reply).item.output) as { external: { text: string } }).external.text;
  };
  return { runtime, peer, time, spoken, run, path: join(opts.cwd, 'notes.txt') };
}

test('a refused retry names the open request to the voice model without running tools again', async () => {
  const { runtime, peer, time, spoken, run } = await call();
  let effects = 0;
  runtime.tools.register(definition('send_note', 'Send a note', {}), () => {
    effects++;
    return Promise.resolve('sent');
  });
  peer.receive({
    type: 'session.input_transcript.delta',
    delta: 'Send the synthetic note',
    start_ms: 0,
    end_ms: 1000,
  });
  await run('send', 'send_note', {});
  peer.event({ type: 'response.created', response: { id: 'continued' } });
  peer.event({
    type: 'response.failed',
    response: {
      id: 'continued',
      error: { code: 'rate_limit_exceeded', message: 'Please try again in 2s.' },
    },
  });
  const continuations = () => peer.requests.filter(({ type }) => type === 'response.create');
  expect(continuations()).toHaveLength(1);
  time.advance(2000);
  expect(continuations()).toHaveLength(2);
  peer.receive({
    type: 'error',
    error: {
      type: 'invalid_request_error',
      client_event_id: continuations()[1]!['event_id'],
      message: 'No response to continue',
    },
  });
  time.advance(60_000);
  expect(continuations()).toHaveLength(2);
  expect(effects).toBe(1);
  expect(spoken('session.thinking.append')).toContain('Send the synthetic note');
  expect(spoken('session.commentary.append')).toContain('still open');
});

test('reading the same state again adds only a short note to the backend history', async () => {
  const { run, path } = await call();
  const input = { path, offset: 0, limit: 4096 };
  const first = await run('first', 'read', input);
  const second = await run('second', 'read', input);
  expect(first).toContain('synthetic state line');
  expect(second).toContain('"unchanged":true');
  expect(second.length).toBeLessThan(first.length / 4);
});
