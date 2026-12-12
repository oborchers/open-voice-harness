/** Optional: bun tests/live/mcp-clients-probe.ts. Requires installed claude and codex. */
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, createToken } from '@ovh/server';
import { clientModel } from '../fixtures/mcp-client-model';

const root = mkdtempSync(join(tmpdir(), 'ovh-client-proof-'));
const home = join(root, 'ovh');
mkdirSync(join(home, 'profiles/offline'), { recursive: true });
writeFileSync(join(home, 'config.toml'), 'config_version=1\n[auth]\nmode="token"\n');
writeFileSync(
  join(home, 'profiles/offline/profile.toml'),
  'config_version=1\n[profile.live]\nadapter="fake"\n[profile.detector]\nimplementation="manual"\n',
);
const options = { home, cwd: root, port: 0, profile: 'offline' };
const token = createToken(options, 'client-proof');
const app = start(options);
let client: 'codex' | 'claude' = 'codex';
const modelReplies = { codex: clientModel('codex'), claude: clientModel('claude') };
const model = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => modelReplies[client]() });
interface Observation {
  client: string;
  method?: string | undefined;
  name?: string | undefined;
  revision: string | null;
  capabilities?: unknown;
  task?: unknown;
  resultType?: string | undefined;
}
const observed: Observation[] = [];
const proxy = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const body = await request.text();
    const value = (body ? JSON.parse(body) : {}) as {
      method?: string | undefined;
      params?: {
        name?: string | undefined;
        capabilities?: unknown;
        task?: unknown;
        _meta?: Record<string, unknown>;
      };
    };
    const headers = new Headers(request.headers);
    headers.delete('host');
    const response = await fetch(new URL('/mcp', app.url), {
      method: request.method,
      headers,
      ...(body ? { body } : {}),
    });
    const text = await response.text();
    const result = (text ? JSON.parse(text) : {}) as { result?: { resultType?: string } };
    observed.push({
      client,
      method: value.method,
      name: value.params?.name,
      revision: request.headers.get('mcp-protocol-version'),
      capabilities:
        value.params?.capabilities ??
        value.params?._meta?.['io.modelcontextprotocol/clientCapabilities'],
      task: value.params?.task,
      resultType: result.result?.resultType,
    });
    return new Response(text || null, { status: response.status, headers: response.headers });
  },
});
// An allowlisted child environment prevents reuse of paid provider credentials or personal config.
const env = {
  PATH: process.env.PATH!,
  HOME: root,
  CLAUDE_CONFIG_DIR: join(root, 'claude'),
  CODEX_HOME: join(root, 'codex'),
  OVH_SENDER_TOKEN: token,
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_API_KEY: 'offline-fixture',
  ANTHROPIC_BASE_URL: String(model.url),
  ENABLE_TOOL_SEARCH: 'false',
};
mkdirSync(env.CLAUDE_CONFIG_DIR);
mkdirSync(env.CODEX_HOME);
async function run(args: string[]) {
  const child = Bun.spawn(args, {
    cwd: root,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill(), 30000);
  try {
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    assert(!stdout.includes(token) && !stderr.includes(token), 'Client exposed the token');
    assert.equal(status, 0, `${args[0]} failed: ${stderr}`);
    return stdout.trim();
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
    '-c',
    'mcp_servers.ovh.tools.notify.approval_mode="approve"',
    '-c',
    'mcp_servers.ovh.tools.ask.approval_mode="approve"',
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
    'Send one notify and ask via ovh.',
  ]);
  client = 'claude';
  await run([
    'claude',
    'mcp',
    'add',
    '--scope',
    'local',
    '--transport',
    'http',
    'ovh',
    `${proxy.url}mcp`,
    '--header',
    'Authorization: Bearer ${OVH_SENDER_TOKEN}',
  ]);
  await run(['claude', 'mcp', 'list']);
  await run([
    'claude',
    '-p',
    'Send one notify and ask via ovh.',
    '--model',
    'offline',
    '--allowedTools',
    'mcp__ovh__notify,mcp__ovh__ask',
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify({
      mcpServers: {
        ovh: {
          type: 'http',
          url: `${proxy.url}mcp`,
          headers: { Authorization: 'Bearer ${OVH_SENDER_TOKEN}' },
        },
      },
    }),
  ]);
  for (const name of ['codex', 'claude']) {
    for (const tool of ['notify', 'ask']) {
      assert(
        observed.some(
          (entry) => entry.client === name && entry.method === 'tools/call' && entry.name === tool,
        ),
      );
      assert(
        app.messages
          .list()
          .some(
            (view) =>
              view.details.text === (tool === 'notify' ? `${name} proof` : `${name} question?`) &&
              view.details.principal === 'client-proof',
          ),
      );
    }
  }
  for (const path of [
    join(env.CODEX_HOME, 'config.toml'),
    join(env.CLAUDE_CONFIG_DIR, '.claude.json'),
  ])
    assert(!readFileSync(path, 'utf8').includes(token), 'Token saved in client configuration');
  console.log(
    JSON.stringify(
      {
        versions,
        observed,
        durableMessages: app.messages.list().length,
        model: 'local deterministic fake',
        voice: 'fake, queue acceptance only',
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
