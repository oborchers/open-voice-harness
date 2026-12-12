/** Optional real-client task proof. All models and agent processes are local fixtures. */
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start, createToken } from '@ovh/server';
import { clientModel } from '../fixtures/mcp-client-model';

const root = mkdtempSync(join(tmpdir(), 'ovh-agent-client-'));
const home = join(root, 'ovh');
mkdirSync(home);
writeFileSync(
  join(home, 'config.toml'),
  `config_version=1
[auth]
mode="token"
[profile.agent_jobs]
agents=["worker"]
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/agent-job-peer.mjs')])}
`,
);
const options = { home, cwd: root, port: 0 };
const token = createToken(options, 'client-proof', true);
const app = start(options);
let client: 'codex' | 'claude' = 'codex';
let taskId = '';
let step = 0;
const observed: {
  client: string;
  method: string;
  name?: string;
  capabilities?: unknown;
  result?: unknown;
}[] = [];
const next = () => {
  const current = step++;
  if (current === 0)
    return {
      name: 'agent_submit',
      args: { agent: 'worker', prompt: 'Offline work', idempotency_key: client },
    };
  if (current === 1) return { name: 'agent_status', args: { task_id: taskId } };
  if (current === 2) return { name: 'agent_result', args: { task_id: taskId } };
  return undefined;
};
let reply = clientModel(client, next);
const model = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (!path.endsWith('/messages') && !path.endsWith('/responses'))
      return Response.json({ input_tokens: 1 });
    return reply();
  },
});
const proxy = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const body = await request.text();
    const value = (body ? JSON.parse(body) : {}) as {
      method: string;
      params?: { name?: string; capabilities?: unknown; _meta?: Record<string, unknown> };
    };
    const headers = new Headers(request.headers);
    headers.delete('host');
    if (value.params?.name === 'agent_result' && taskId) await finished(taskId);
    const response = await fetch(new URL('/mcp', app.url), {
      method: request.method,
      headers,
      ...(body ? { body } : {}),
    });
    const text = await response.text();
    const result = (text ? JSON.parse(text) : {}) as {
      result?: { taskId?: string; structuredContent?: { taskId?: string } };
    };
    if (value.params?.name === 'agent_submit') {
      taskId = result.result?.taskId ?? result.result?.structuredContent?.taskId ?? '';
      // Keep submission immediate. Only the result query waits for the fixture to finish.
    }
    observed.push({
      client,
      method: value.method,
      ...(value.params?.name ? { name: value.params.name } : {}),
      capabilities:
        value.params?.capabilities ??
        value.params?._meta?.['io.modelcontextprotocol/clientCapabilities'],
      result: result.result,
    });
    return new Response(text || null, { status: response.status, headers: response.headers });
  },
});
function finished(id: string): Promise<void> {
  if (app.store.record(id)?.state === 'completed') return Promise.resolve();
  return new Promise((done) => {
    const off = app.store.subscribe((event) => {
      if (event.refs.includes(id) && app.store.record(id)?.state === 'completed') {
        off();
        done();
      }
    });
  });
}
const env = {
  PATH: process.env.PATH!,
  HOME: root,
  CODEX_HOME: join(root, 'codex'),
  CLAUDE_CONFIG_DIR: join(root, 'claude'),
  OVH_SENDER_TOKEN: token,
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  ANTHROPIC_API_KEY: 'offline-fixture',
  ANTHROPIC_BASE_URL: String(model.url),
  ENABLE_TOOL_SEARCH: 'false',
  CLAUDE_AUTO_BACKGROUND_TASKS: '1',
  CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '2000',
};
mkdirSync(env.CODEX_HOME);
mkdirSync(env.CLAUDE_CONFIG_DIR);
async function run(args: string[], stream = false): Promise<string> {
  const child = Bun.spawn(args, {
    cwd: root,
    env,
    stdin: stream ? 'pipe' : 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill(), 30000);
  let output = '';
  const read = async () => {
    for await (const chunk of child.stdout) {
      output += new TextDecoder().decode(chunk);
      if (stream && output.includes('"type":"result"') && taskExchangeFinished())
        void child.stdin?.end();
    }
  };
  if (stream)
    void child.stdin?.write(
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: 'Submit an offline job through OVH, then read status and result.',
        },
      }) + '\n',
    );
  try {
    const [, stderr, status] = await Promise.all([
      read(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    assert(!output.includes(token) && !stderr.includes(token), 'Client exposed token');
    if (status !== 0) console.error(JSON.stringify({ observed, output }));
    assert.equal(status, 0, `${args[0]} failed: ${stderr}`);
    return output.trim();
  } finally {
    clearTimeout(timer);
  }
}
try {
  const versions = {
    claude: await run(['claude', '--version']),
    codex: await run(['codex', '--version']),
  };
  await run([
    'codex',
    'mcp',
    'add',
    'ovh',
    '--url',
    `${proxy.url}mcp`,
    '--bearer-token-env-var',
    'OVH_SENDER_TOKEN',
  ]);
  await run([
    'codex',
    'exec',
    '--skip-git-repo-check',
    '-c',
    'approval_policy="never"',
    ...['agent_submit', 'agent_status', 'agent_result'].flatMap((name) => [
      '-c',
      `mcp_servers.ovh.tools.${name}.approval_mode="approve"`,
    ]),
    '-c',
    'model_provider="proof"',
    '-c',
    'model="proof"',
    '-c',
    'model_providers.proof.name="proof"',
    '-c',
    `model_providers.proof.base_url="${model.url}"`,
    '-c',
    'model_providers.proof.wire_api="responses"',
    'Submit an offline job and read its result.',
  ]);
  client = 'claude';
  step = 0;
  taskId = '';
  reply = clientModel(client, next);
  const mcp = JSON.stringify({
    mcpServers: {
      ovh: {
        type: 'http',
        url: `${proxy.url}mcp`,
        headers: { Authorization: 'Bearer ${OVH_SENDER_TOKEN}' },
      },
    },
  });
  await run(
    [
      'claude',
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'offline',
      '--allowedTools',
      'mcp__ovh__agent_submit,mcp__ovh__agent_status,mcp__ovh__agent_result',
      '--strict-mcp-config',
      '--mcp-config',
      mcp,
    ],
    true,
  );
  for (const name of ['codex', 'claude']) {
    for (const tool of ['agent_submit', 'agent_status', 'agent_result'])
      assert(
        observed.some((entry) => entry.client === name && entry.name === tool),
        `${name}: missing ${tool}`,
      );
    assert(
      observed.some(
        (entry) =>
          entry.client === name &&
          entry.name === 'agent_result' &&
          JSON.stringify(entry.result).includes('Offline job result'),
      ),
      `${name}: missing result`,
    );
  }
  const claudeTasks = observed.some(
    (entry) => entry.client === 'claude' && entry.method === 'tasks/get',
  );
  assert.equal(
    observed.some(
      (entry) =>
        entry.client === 'claude' &&
        entry.name === 'agent_submit' &&
        (entry.result as { resultType?: string })?.resultType === 'task',
    ),
    claudeTasks,
    'Claude task response and polling disagree',
  );
  assert(!readFileSync(join(env.CODEX_HOME, 'config.toml'), 'utf8').includes(token));
  console.log(
    JSON.stringify(
      {
        versions,
        claudeTasks,
        observed,
        models: 'local deterministic fake',
        agents: 'local ACP fixture',
      },
      null,
      2,
    ),
  );
} finally {
  app.close();
  await proxy.stop(true);
  await model.stop(true);
  rmSync(root, { recursive: true, force: true });
}

function taskExchangeFinished(): boolean {
  const native = observed.some(
    (entry) =>
      entry.client === 'claude' &&
      entry.name === 'agent_submit' &&
      (entry.result as { resultType?: string })?.resultType === 'task',
  );
  return (
    !native ||
    observed.some(
      (entry) =>
        entry.client === 'claude' &&
        entry.method === 'tasks/get' &&
        (entry.result as { status?: string })?.status === 'completed',
    )
  );
}
