import { statusArgs } from '../fixtures/tool-args';
import { waitAgentTask } from './agent-wait';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startTestRuntime as start } from '../fixtures/runtime';
import { taskText } from '@ovh/core';

test('real ACP children share the configurable runtime limit, queue FIFO, and cancel independently', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-acp-pool-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const log = join(cwd, 'effects');
  const agent = (name: string) => `[profile.agents.${name}]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-pool-peer.mjs'), log])}
maxConcurrentTasks=2
queueLimit=2
`;
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
agent_process_limit=2
[profile.strings]
agent_queued="Der Auftrag wartet auf einen freien Platz."
${agent('worker')}${agent('other')}`,
  );
  const runtime = start({ cwd, home, port: 0 });
  try {
    const first = runtime.agents.submit('worker', taskText('First'), 'first');
    const second = runtime.agents.submit('worker', taskText('Second'), 'second');
    await Promise.all([
      waitAgentTask(runtime.store, first.taskId, 'waiting_input'),
      waitAgentTask(runtime.store, second.taskId, 'waiting_input'),
    ]);
    const third = runtime.agents.submit('other', taskText('Third'), 'third');
    await waitAgentTask(runtime.store, third.taskId, 'queued');
    expect(await runtime.agents.status(third.taskId)).toMatchObject({
      state: 'queued',
      statusNotice: 'Der Auftrag wartet auf einen freien Platz.',
    });
    const spoken = JSON.parse(
      (await runtime.tools.invoke('status', statusArgs(third.taskId))).text,
    ) as { result: { statusNotice: string } };
    expect(spoken.result.statusNotice).toBe('Der Auftrag wartet auf einen freien Platz.');
    expect(
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string })
        .filter((item) => item.type === 'process'),
    ).toHaveLength(2);
    expect(
      runtime.inputs
        .list()
        .map((input) => input.taskId)
        .sort(),
    ).toEqual([first.taskId, second.taskId].sort());
    await runtime.agents.cancel(first.taskId);
    await waitAgentTask(runtime.store, first.taskId, 'cancelled');
    await waitAgentTask(runtime.store, third.taskId, 'waiting_input');
    expect(runtime.agents.result(second.taskId).state).toBe('waiting_input');
    expect(runtime.agents.result(second.taskId).output).not.toBe(
      runtime.agents.result(third.taskId).output,
    );
    expect(
      runtime.inputs
        .list()
        .map((input) => input.taskId)
        .sort(),
    ).toEqual([second.taskId, third.taskId].sort());
    const secondQuestion = runtime.inputs.list().find((input) => input.taskId === second.taskId)!;
    await runtime.inputs.answer({ requestId: secondQuestion.requestId, outcome: 'declined' });
    await waitAgentTask(runtime.store, second.taskId, 'completed');
    expect(runtime.agents.result(third.taskId).state).toBe('waiting_input');
    expect(runtime.agents.submit('worker', taskText('First'), 'first')).toEqual(first);
    expect(
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string })
        .filter((item) => item.type === 'prompt'),
    ).toHaveLength(3);
  } finally {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
});
