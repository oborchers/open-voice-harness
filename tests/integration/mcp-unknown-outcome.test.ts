import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ExternalAgentResult, TaskId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { waitAgentTask } from './agent-wait';
import { client, provider } from './live-tool-helper';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { rpc } from './mcp-helper';

const tokenName = 'OVH_UNKNOWN_OUTCOME_TOKEN';
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
  delete process.env[tokenName];
});

/** An OVH that runs agent jobs for other servers. */
function worker() {
  const files = workspace();
  put(
    join(files.home, 'config.toml'),
    `config_version=1
[profile.live]
adapter="fake"
[profile.agent_jobs]
agents=["worker"]
[profile.recovery]
graceSeconds=0.05
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-pool-peer.mjs'), join(files.root, 'processes')])}
`,
  );
  const token = createToken(files, 'caller', true);
  const launch = (port: number) => {
    const app = startTestRuntime({ ...files, port });
    let open = true;
    const close = () => {
      if (open) app.close();
      open = false;
    };
    cleanup.push(close);
    return { app, close };
  };
  const runs = () =>
    readFileSync(join(files.root, 'processes'), 'utf8')
      .trim()
      .split('\n')
      .filter((line) => (JSON.parse(line) as { type: string }).type === 'prompt').length;
  return { token, launch, runs };
}

/** An OVH whose voice model hands work to the other one over MCP. */
function caller(url: string) {
  const files = workspace(`[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
`);
  put(
    join(files.home, 'mcp.toml'),
    `config_version=1
[servers.other]
transport="http"
url="${url}mcp"
bearer_token_env_var="${tokenName}"
`,
  );
  return () => {
    const peer = provider();
    const runtime = startTestRuntime(files, { liveSockets: peer.factory });
    let open = true;
    const close = () => {
      if (open) runtime.close();
      open = false;
    };
    cleanup.push(close);
    return { peer, runtime, close };
  };
}

test('an unknown agent task outcome stays unknown for another OVH after both restart', async () => {
  const remote = worker();
  const first = remote.launch(0);
  process.env[tokenName] = remote.token;
  const launch = caller(first.app.url);
  const before = launch();
  const session = before.runtime.messages.ports.sessionId;
  await before.runtime.mcp.load('other');
  await client(before.runtime.url, cleanup);
  const submitted = before.peer.result('submit');
  before.peer.call('submit', 'mcp_call', {
    name: 'other__agent_submit',
    arguments: JSON.stringify({ agent: 'worker', prompt: 'Build it', idempotency_key: 'build' }),
  });
  const { item } = await submitted;
  const { external } = JSON.parse(item.output) as { external: { text: string } };
  const receipt = outcome(external) as unknown as { result: { taskId: TaskId } };
  const { taskId } = receipt.result;
  await waitAgentTask(first.app.store, taskId, 'waiting_input');
  const [call] = before.runtime.store.remoteMcp.pending(session);
  before.close();
  first.close();

  const restarted = remote.launch(Number(new URL(first.app.url).port));
  const auth = { Authorization: `Bearer ${remote.token}` };
  const polled = await rpc(restarted.app.url, 'tasks/get', { taskId }, true, auth);
  expect(polled.result).toMatchObject({
    status: 'failed',
    error: { data: { outcome: 'unknown' } },
  });
  const status = await rpc(
    restarted.app.url,
    'tools/call',
    { name: 'agent_status', arguments: { task_id: taskId } },
    false,
    auth,
  );
  expect(status.result['structuredContent'] as ExternalAgentResult).toMatchObject({
    state: 'unknown',
  });

  const after = launch();
  const settled = Promise.withResolvers<void>();
  const check = () => {
    if (!after.runtime.store.remoteMcp.pending(session).length) settled.resolve();
  };
  cleanup.push(after.runtime.store.subscribe(check));
  check();
  await settled.promise;
  const task = after.runtime.store.remoteMcp.read(session, call!.id)?.data.remoteTask;
  expect(task).toMatchObject({
    state: 'unknown',
    result: { message: 'Task outcome unknown', data: { outcome: 'unknown' } },
  });
  // The notice that was delivered, and the entry that the conversation shows.
  const notices = after.runtime.store
    .messages(session)
    .map(({ data }) => data as { originId?: string; text: string })
    .filter(({ originId }) => originId === call!.id);
  expect(notices).toHaveLength(1);
  expect(notices[0]!.text).toStartWith('Task outcome could not be verified');
  expect(notices[0]!.text).toContain('Repeating it is not safe.');
  const reply = after.runtime.store.conversations
    .history(session)
    .find(({ toolEvent }) => toolEvent?.kind === 'task_reply');
  expect(reply?.toolEvent).toMatchObject({ state: 'unknown' });
  expect(remote.runs()).toBe(1);
});
