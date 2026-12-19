import { agentLaunchEnvironment } from '@ovh/live';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { taskText } from '@ovh/core';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';
import { parseId } from '@ovh/core/contracts';
import { clock } from '../../packages/server/src/platform/runtime';
import { scheduler } from '../../packages/server/src/platform/provider';
import { virtualTime } from '../unit/time';

// Synthetic values only. Assert presence instead of printing environment values.
test('generic launch uses PATH, preserves argv and inherits only selected extra environment names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-acp-launch-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const names = [
    'ACP_SELECTED_TEST',
    'ACP_UNSELECTED_TEST',
    'OVH_OIDC_CLIENT_SECRET',
    'OVH_SECRETS_MODULE',
    'CODEX_HOME',
    'CODEX_CONFIG',
    'OPENAI_API_KEY',
  ];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) process.env[name] = 'synthetic-only';
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(basename(process.execPath))}
args=${JSON.stringify(['-e', 'console.log(JSON.stringify({selected:!!process.env.ACP_SELECTED_TEST,unselected:!!process.env.ACP_UNSELECTED_TEST,oidc:!!process.env.OVH_OIDC_CLIENT_SECRET,secrets:!!process.env.OVH_SECRETS_MODULE,codex:!!process.env.CODEX_CONFIG,codexHome:!!process.env.CODEX_HOME,key:!!process.env.OPENAI_API_KEY,arg:process.argv.at(-1)}));setInterval(()=>{},1000)', 'argument with spaces & $(literal)'])}
env_allow=["ACP_SELECTED_TEST"]
effect_guarantee="opaque"
`,
  );
  let received: (line: string) => void = () => {};
  const line = new Promise<string>((done) => {
    received = done;
  });
  const processes = new AgentProcesses(agentLaunchEnvironment);
  const runtime = start(
    { cwd: root, home, port: 0 },
    {
      agents: {
        processes: {
          open: (launch, events) => {
            expect(launch.launcher).toBe('acp');
            expect(launch.env_allow).toEqual(['ACP_SELECTED_TEST']);
            return processes.open(launch, { ...events, line: received });
          },
        },
      },
    },
  );
  try {
    // The test child only reports its environment; cancel the pending handshake afterwards.
    await runtime.agents.start('worker');
    runtime.agents.submit('worker', taskText('Inspect environment'), 'environment');
    expect(JSON.parse(await line)).toEqual({
      selected: true,
      unselected: false,
      oidc: false,
      secrets: false,
      codex: false,
      codexHome: false,
      key: false,
      arg: 'argument with spaces & $(literal)',
    });
    processes.close();
    // The unconfirmed task never dispatches a prompt.
  } finally {
    runtime.close();
    processes.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

for (const outcome of ['declined', 'timeout'] as const)
  test(`generic ACP permissions never self-approve: ${outcome}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ovh-acp-permission-'));
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile.agents.worker]
backend="acp"
requestTimeoutMs=100
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-generic.mjs')])}
`,
    );
    const runtime = start({ cwd: root, home, port: 0 });
    const time = virtualTime();
    const wall = spyOn(clock, 'now').mockImplementation(time.clock.now);
    const timers = spyOn(scheduler, 'after').mockImplementation((ms, work) =>
      time.scheduler.after(ms, work),
    );
    let asked: () => void = () => {};
    const pending = new Promise<void>((done) => {
      asked = done;
    });
    const stop = runtime.attention.subscribe(asked);
    try {
      await runtime.agents.start('worker');
      const task = runtime.agents.submit('worker', taskText('Read probe file'), 'one');
      await pending;
      expect(runtime.agents.result(task.taskId).state).toBe('waiting_input');
      const request = runtime.inputs.list()[0]!;
      expect(request.options.map((o) => o.id)).toEqual(['read-once', 'no-read']);
      expect(Date.parse(request.expiresAt!) - Date.parse(clock.now())).toBe(100);
      // Subscribe before answering or advancing the expiry timer.
      const completed = new Promise<string>((done) => {
        const unsubscribe = runtime.store.subscribe((event) => {
          if (
            event.type === 'record.changed' &&
            runtime.agents.result(task.taskId).state === 'completed'
          ) {
            unsubscribe();
            done(runtime.agents.result(task.taskId).output);
          }
        });
      });
      if (outcome === 'declined')
        await runtime.inputs.answer({ requestId: request.requestId, outcome });
      else {
        time.advance(99);
        expect(runtime.inputs.list()).toHaveLength(1);
        expect(runtime.agents.result(task.taskId).state).toBe('waiting_input');
        time.advance(1);
      }
      expect(await completed).toBe(outcome === 'declined' ? 'declined:no-read' : 'cancelled');
    } finally {
      stop();
      runtime.close();
      timers.mockRestore();
      wall.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('the platform blocks reserved environment names even for direct launch callers', () => {
  const processes = new AgentProcesses(agentLaunchEnvironment);
  try {
    for (const defaults of [{ env_allow: ['OVH_TOKEN'] }, { env: { OVH_TOKEN: 'synthetic-only' } }])
      expect(() =>
        processes.open(
          {
            agentId: parseId('agt', 'agt_' + '7'.repeat(26)),
            cwd: process.cwd(),
            command: process.execPath,
            args: [],
            rules: [],
            skills: [],
            mcpServers: [],
            launcher: 'acp',
            ...defaults,
          },
          { line: () => {}, lost: () => {} },
        ),
      ).toThrow('Reserved');
  } finally {
    processes.close();
  }
});
