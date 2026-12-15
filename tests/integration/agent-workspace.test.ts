import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { taskText } from '@ovh/core';
import { startTestRuntime as start } from '../fixtures/runtime';

test.each([
  { name: 'Codex', harness: 'codex', cwd: undefined, trusted: true },
  { name: 'Claude Code', harness: 'claude-code', cwd: undefined, trusted: false },
  { name: 'Pi', harness: undefined, cwd: undefined, trusted: false },
  { name: 'Codex in a trusted override', harness: 'codex', cwd: 'trusted', trusted: true },
  { name: 'Codex in an unlisted override', harness: 'codex', cwd: 'unlisted', trusted: false },
  {
    name: 'Codex through a symlink to a trusted override',
    harness: 'codex',
    cwd: 'alias',
    target: 'trusted',
    trusted: true,
  },
  {
    name: 'Codex through a symlink to an unlisted override',
    harness: 'codex',
    cwd: 'alias',
    target: 'unlisted',
    trusted: false,
  },
  {
    name: 'Codex with an explicitly selected symlink to a trusted override',
    harness: 'codex',
    cwd: 'alias',
    target: 'trusted',
    trusted: true,
    explicit: true,
  },
  {
    name: 'Codex with an explicitly selected symlink to an unlisted override',
    harness: 'codex',
    cwd: 'alias',
    target: 'unlisted',
    trusted: false,
    explicit: true,
  },
])('$name in a folder without Git', async ({ harness, cwd, target, trusted, explicit }) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ovh-agent-workspace-'));
  const work = join(root, 'work');
  const home = join(root, 'home');
  const agentCwd = join(work, target ?? cwd ?? '.');
  mkdirSync(work);
  mkdirSync(home);
  if (cwd) mkdirSync(agentCwd);
  if (target) symlinkSync(agentCwd, join(work, 'alias'), 'dir');
  expect(existsSync(join(agentCwd, '.git'))).toBe(false);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
trusted_folders=[${JSON.stringify(`${work}/../work/trusted`)}]
[profile.agents.worker]
backend="acp"
${harness ? `harness=${JSON.stringify(harness)}` : ''}
${cwd ? `cwd=${JSON.stringify(cwd)}` : ''}
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-workspace.ts')])}
`,
  );
  const runtime = start({ cwd: work, home, port: 0 });
  try {
    await runtime.agents.start('worker');
    const task = runtime.agents.submit(
      'worker',
      taskText('Report the working folder'),
      'workspace',
      [],
      explicit ? { workingFolder: join(work, 'alias') } : undefined,
    );
    expect(task.workingFolder).toBe(agentCwd);
    const result = await new Promise<ReturnType<typeof runtime.agents.result>>((done) => {
      const unsubscribe = runtime.store.subscribe(() => {
        const result = runtime.agents.result(task.taskId);
        if (!['completed', 'failed', 'waiting_input'].includes(result.state)) return;
        unsubscribe();
        done(result);
      });
    });
    expect(result.state).toBe('completed');
    expect(JSON.parse(result.output ?? '')).toEqual({
      cwd: agentCwd,
      sessionCwd: explicit ? agentCwd : cwd ? join(work, cwd) : work,
      config: trusted ? { projects: { [agentCwd]: { trust_level: 'trusted' } } } : null,
    });
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});
