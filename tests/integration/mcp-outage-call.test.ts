import { afterEach, expect, test } from 'bun:test';
import { statusArgs } from '../fixtures/tool-args';
import { cleanup, outcome } from './mcp-helpers';
import { roundtrip, type Roundtrip } from './roundtrip-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const returned = 'The MCP server sessions is reachable again.';
const request = { name: 'research', text: 'Which build?' };
const unreachable = {
  status: 'failed',
  reason: 'server_unreachable',
  server: 'sessions',
  delivery: 'not_sent',
};

/** The model calls ask_session and gets the output with its call ID. */
async function send(f: Roundtrip, callId: string) {
  const output = f.peer.result(callId);
  f.peer.call(callId, 'mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify(request),
  });
  const { external } = JSON.parse((await output).item.output) as {
    external: { id: string; text: string };
  };
  return { id: external.id, ...outcome(external) };
}

test('a server that stops during a call is named once as not sent and its return is silent', async () => {
  const f = await roundtrip();
  await f.server.stop();
  const first = await send(f, 'first');
  expect(first).toMatchObject({ status: 'failed', result: unreachable });
  const second = await send(f, 'second');
  expect(second).toMatchObject({ status: 'failed', result: unreachable });
  await f.quiet('after-failure');
  expect(await f.tool('lookup', 'status', statusArgs(first.id) as never)).toMatchObject({
    status: 'succeeded',
    result: { status: 'not_sent', callId: first.id, reason: 'server_unreachable' },
  });
  await f.quiet('after-status');
  expect(f.server.calls).toHaveLength(0);
  expect(f.silent(returned)).toHaveLength(0);

  f.server.start();
  const spoken = f.sent('session.commentary.append').length;
  const deadline = AbortSignal.timeout(15000);
  while (!f.silent(returned).length) {
    deadline.throwIfAborted();
    await Bun.sleep(100);
  }
  await f.pause();
  await f.settle(60000);
  // The model knows, nobody was told, and nothing was sent on its own.
  expect(f.silent(returned)).toHaveLength(1);
  expect(f.sent('session.commentary.append')).toHaveLength(spoken);
  expect(f.server.calls).toHaveLength(0);

  // On the user's wish the model sends the same request again.
  const resent = await send(f, 'resent');
  expect(resent).toMatchObject({ status: 'succeeded', result: { resultType: 'task' } });
  expect(f.server.calls).toHaveLength(1);
  expect(f.server.effects()).toBe(1);
}, 40000);
