import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseConfig } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { start, trust } from '@ovh/server';
import { argumentsFor } from '../../apps/cli';
import { waitAgentTask } from './agent-wait';

const read = (path: string) => readFileSync(path, 'utf8');

test('CLI help lists all commands and flags and exits without creating a home', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-help-'));
  try {
    for (const args of [['--help'], ['-h'], ['secrets', 'set', '--help'], ['report', '--help']]) {
      const result = Bun.spawnSync([process.execPath, resolve('apps/cli/index.ts'), ...args], {
        cwd: root,
        env: { HOME: root, PATH: '' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(result.exitCode).toBe(0);
      expect(result.stderr.toString()).toBe('');
      const output = result.stdout.toString();
      for (const command of ['trust', 'token create', 'secrets set', 'report'])
        expect(output).toContain(command);
      for (const flag of [
        '--home',
        '--profile',
        '--host',
        '--port',
        '--new',
        '--open',
        '--json',
        '--as-of',
        '--stdin',
        '-h',
        '--help',
      ])
        expect(output).toContain(flag);
      expect(existsSync(join(root, '.ovh'))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('every example profile validates and leaves agent task and question deadlines unset', () => {
  const profiles = [...new Bun.Glob('examples/**/*.toml').scanSync('.')].filter(
    (path) => !['hooks.toml', 'mcp.toml'].some((name) => path.endsWith(name)),
  );
  expect(profiles.length).toBeGreaterThan(10);
  for (const path of profiles) {
    const config = parseConfig(Bun.TOML.parse(read(path)));
    for (const agent of Object.values(config.profile?.agents ?? {})) {
      expect(agent.operationTimeoutMs, path).toBeUndefined();
      expect(agent.requestTimeoutMs, path).toBeUndefined();
    }
  }
});

const adapters = {
  claude: '@agentclientprotocol/claude-agent-acp@0.117.1',
  codex: '@agentclientprotocol/codex-acp@2.14.0',
  pi: 'pi-acp@0.0.36',
};

for (const [agent, adapter] of Object.entries(adapters)) {
  test(`README setup reaches a first ${agent} task with copied profiles and offline ports`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-onboarding-')));
    const home = join(root, '.ovh');
    const cwd = join(root, 'project');
    mkdirSync(cwd);
    mkdirSync(home);
    expect(readdirSync(home)).toEqual([]);
    const profileFolder = join(home, 'profiles/german');
    mkdirSync(profileFolder, { recursive: true });
    const voice = read('examples/german/profile.toml');
    const agentConfig = read(`examples/acp/${agent}.toml`).split('\n').slice(1).join('\n');
    writeFileSync(join(profileFolder, 'profile.toml'), voice + '\n' + agentConfig);
    writeFileSync(join(home, 'AGENTS.md'), 'Report only tool-confirmed effects.');
    writeFileSync(join(cwd, 'AGENTS.md'), 'Keep the probe unchanged.');
    writeFileSync(join(cwd, 'probe.txt'), 'A short onboarding probe.');
    const options = argumentsFor(['--home', home, '--profile', 'german', '--port', '0'], cwd);
    trust(options);
    // Replace only paid voice transport. Keep all other copied settings intact.
    writeFileSync(
      join(profileFolder, 'profile.toml'),
      (voice + '\n' + agentConfig).replace('adapter = "gpt-live"', 'adapter = "fake"'),
    );
    let launched = false;
    let prompted = false;
    const runtime = start(options, {
      agents: {
        processes: {
          open: (launch, events) => {
            launched = true;
            expect(launch.cwd).toBe(cwd);
            expect(launch.command).toBe('npx');
            expect(launch.args).toEqual(['--yes', adapter]);
            return Promise.resolve({
              close: () => {},
              send: (line) => {
                const request = JSON.parse(line) as {
                  id?: number;
                  method: string;
                  params?: unknown;
                };
                if (request.id === undefined) return;
                let result: object = {};
                if (request.method === 'initialize') result = { protocolVersion: 1 };
                if (request.method === 'session/new') result = { sessionId: 'onboarding' };
                if (request.method === 'session/prompt') {
                  prompted = true;
                  expect(JSON.stringify(request.params)).toContain('probe.txt');
                  events.line(
                    JSON.stringify({
                      method: 'session/update',
                      params: {
                        sessionId: 'onboarding',
                        update: {
                          sessionUpdate: 'agent_message_chunk',
                          content: { type: 'text', text: read(join(launch.cwd, 'probe.txt')) },
                        },
                      },
                    }),
                  );
                  result = { stopReason: 'end_turn' };
                }
                queueMicrotask(() => events.line(JSON.stringify({ id: request.id, result })));
              },
            });
          },
        },
      },
    });
    try {
      expect(runtime.config.projectTrusted).toBe(true);
      expect(runtime.config.values.profile.idle?.policy).toBe('active');
      expect(JSON.stringify(runtime.sources)).toContain('Report only tool-confirmed effects.');
      expect(JSON.stringify(runtime.sources)).toContain('Keep the probe unchanged.');
      expect((await fetch(runtime.url)).status).toBe(200);
      expect((await runtime.tools.invoke('agent_list', {})).text).toContain(agent);
      const submitted = JSON.parse(
        (
          await runtime.tools.invoke('agent_submit', {
            agent,
            prompt: 'Read probe.txt and summarize it. Do not change files.',
            idempotency_key: 'first-task',
          })
        ).text,
      ) as { status: string; result: { taskId: string } };
      expect(submitted.status).toBe('succeeded');
      const taskId = parseId('task', submitted.result.taskId);
      await waitAgentTask(runtime.store, taskId, 'completed');
      for (const tool of ['agent_status', 'agent_result']) {
        const response = await runtime.tools.invoke(tool, { task_id: taskId });
        expect(JSON.parse(response.text)).toMatchObject({
          status: 'succeeded',
          result: { state: 'completed', output: 'A short onboarding probe.' },
        });
      }
      expect(launched).toBe(true);
      expect(prompted).toBe(true);
      expect(read(join(cwd, 'probe.txt'))).toBe('A short onboarding probe.');
    } finally {
      runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
