import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';

for (const harness of ['claude-code', 'codex-acp'])
  for (const model of [undefined, 'test-model']) {
    test(`${harness} model ${model ?? 'unspecified'} reaches the child without an implicit override`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'ovh-acp-model-'));
      const home = join(root, 'home');
      mkdirSync(home);
      writeFileSync(
        join(home, 'config.toml'),
        `config_version=1
[profile.agents.worker]
backend=${JSON.stringify(harness === 'codex-acp' ? 'codex-acp' : 'acp')}
${harness === 'claude-code' ? 'harness="claude-code"' : ''}
${model ? 'harness_model="test-model"' : ''}
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify(['-e', 'console.log(JSON.stringify({model:process.env.ANTHROPIC_MODEL,codex:process.env.CODEX_CONFIG?JSON.parse(process.env.CODEX_CONFIG):null,literal:process.env.CUSTOM_MODE}));setInterval(()=>{},1000)'])}
[profile.agents.worker.env]
CUSTOM_MODE="quiet"
`,
      );
      const processes = new AgentProcesses();
      let received: (line: string) => void = () => {};
      const output = new Promise<string>((done) => {
        received = done;
      });
      const runtime = start(
        { cwd: root, home, port: 0 },
        {
          agents: {
            processes: {
              open: (launch, events) => {
                expect(launch.launcher).toBe(harness);
                expect(launch.harness_model).toBe(model);
                return processes.open(launch, { ...events, line: received });
              },
            },
          },
        },
      );
      try {
        const connecting = runtime.agents.start('worker');
        const value = JSON.parse(await output) as {
          model?: string;
          codex: { model?: string } | null;
          literal: string;
        };
        expect(value.literal).toBe('quiet');
        if (harness === 'claude-code') {
          expect(value.model).toBe(model);
          expect(value.codex).toBeNull();
        } else {
          expect(value.codex).toEqual(model ? { model } : null);
          expect(value.model).toBeUndefined();
        }
        processes.close();
        expect(connecting).rejects.toThrow();
      } finally {
        runtime.close();
        processes.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

test('unknown model mapping never guesses a vendor from a wrapper command', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-acp-model-unknown-'));
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.agents.worker]
backend="acp"
harness_model="test-model"
command=${JSON.stringify(process.execPath)}
`,
  );
  const runtime = start({ cwd: root, home, port: 0 });
  try {
    expect(runtime.agents.start('worker')).rejects.toThrow('known harness');
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});
