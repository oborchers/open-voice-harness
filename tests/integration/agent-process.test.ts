import { agentLaunchEnvironment } from '@ovh/live';
import { expect, test } from 'bun:test';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';
import { AcpAgent } from '@ovh/agents';
import { clock, identity } from '../../packages/server/src/platform/runtime';
import { scheduler } from '../../packages/server/src/platform/provider';
import { parseId } from '@ovh/core/contracts';
import type { AgentEvent, AgentLaunch } from '@ovh/core/contracts';
import { conversationId, taskText } from '@ovh/core';

const agentId = parseId('agt', 'agt_' + '1'.repeat(26));
function launch(mode: string): AgentLaunch {
  return {
    agentId,
    cwd: process.cwd(),
    command: process.execPath,
    args: ['tests/fixtures/acp-peer.ts', mode],
    rules: [],
    skills: [],
    mcpServers: [],
  };
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function tracked(options: { limit?: number } = {}) {
  let pid = 0,
    stderr = '';
  let end: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    end = resolve;
  });
  const processes = new AgentProcesses(agentLaunchEnvironment, {
    ...options,
    onProcess: (value, event, errors) => {
      pid = value;
      if (event === 'closed') {
        stderr = errors;
        end();
      }
    },
  });
  return { processes, closed, pid: () => pid, stderr: () => stderr };
}
test('agent process frames partial lines, bounds stderr and enforces process limits', async () => {
  const t = tracked({ limit: 1 });
  const lines: string[] = [];
  let received: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    received = resolve;
  });
  const channel = await t.processes.open(launch('partial'), {
    line: (line) => {
      lines.push(line);
      received();
    },
    lost: () => {},
  });
  channel.send('{}');
  await ready;
  expect(lines).toEqual(['{"partial":true}']);
  expect(alive(t.pid())).toBe(true);
  expect(t.processes.open(launch('echo'), { line: () => {}, lost: () => {} })).rejects.toThrow(
    'limit',
  );
  channel.close();
  expect(() => channel.send('{}')).toThrow('unavailable');
  channel.close();
  await t.closed;
  expect(alive(t.pid())).toBe(false);
  t.processes.close();
  const err = tracked();
  const ch = await err.processes.open(launch('stderr'), { line: () => {}, lost: () => {} });
  ch.send('{}');
  // Wait for stdout to prove the peer processed its initial stderr first.
  const done = tracked();
  const process2 = await done.processes.open(launch('exit'), { line: () => {}, lost: () => {} });
  process2.send('{}');
  await done.closed;
  ch.close();
  await err.closed;
  expect(err.stderr().length).toBeLessThanOrEqual(8192);
  err.processes.close();
  done.processes.close();
});
test('process shutdown terminates a group even when the child ignores TERM', async () => {
  const t = tracked();
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const ch = await t.processes.open(launch('ignore-term'), { line: resolveReady, lost: () => {} });
  ch.send(JSON.stringify({ id: 1, method: 'initialize' }));
  await ready;
  t.processes.close();
  await t.closed;
  expect(alive(t.pid())).toBe(false);
  expect(() => ch.send('{}')).toThrow('unavailable');
  expect(t.processes.open(launch('echo'), { line: () => {}, lost: () => {} })).rejects.toThrow(
    'limit',
  );
});
test('oversized streams and missing executable cannot leave an agent process behind', async () => {
  const t = tracked();
  await t.processes.open(launch('oversized'), { line: () => {}, lost: () => {} });
  await t.closed;
  expect(alive(t.pid())).toBe(false);
  t.processes.close();
  const missing = new AgentProcesses(agentLaunchEnvironment);
  expect(
    missing.open(
      { ...launch('echo'), command: '/no-such-acp-binary' },
      { line: () => {}, lost: () => {} },
    ),
  ).rejects.toThrow();
  missing.close();
});
test('real child ACP permission remains pending and closing the backend removes the process', async () => {
  const t = tracked();
  const backend = new AcpAgent({ agentId, process: t.processes, clock, ids: identity, scheduler });
  let request: (event: AgentEvent) => void = () => {};
  const pending = new Promise<AgentEvent>((resolve) => {
    request = resolve;
  });
  backend.subscribe((event) => {
    if (event.type === 'request') request(event);
  });
  await backend.startAgent(launch('permission'));
  const taskId = parseId('task', identity.next('task'));
  const sessionId = parseId('ses', identity.next('ses'));
  backend.submit({
    agentId,
    taskId,
    sessionId,
    conversationId: conversationId(sessionId),
    prompt: taskText('Run tests'),
    idempotencyKey: 'one',
  });
  const event = await pending;
  expect(event.request?.options[0]?.id).toBe('once');
  await backend.answerRequest({
    requestId: event.request!.requestId,
    outcome: 'answered',
    optionId: 'once',
  });
  backend.close();
  await t.closed;
  expect(alive(t.pid())).toBe(false);
  expect(backend.status(taskId)).toBe('unknown');
  t.processes.close();
});
test('a child crash during work is unknown and never completed', async () => {
  const t = tracked();
  const backend = new AcpAgent({ agentId, process: t.processes, clock, ids: identity, scheduler });
  await backend.startAgent(launch('crash'));
  const taskId = parseId('task', identity.next('task'));
  const sessionId = parseId('ses', identity.next('ses'));
  backend.submit({
    agentId,
    taskId,
    sessionId,
    conversationId: conversationId(sessionId),
    prompt: taskText('Run tests'),
    idempotencyKey: 'one',
  });
  await t.closed;
  expect(backend.status(taskId)).toBe('unknown');
  backend.close();
  t.processes.close();
});

test('an adapter that exits on its own cannot leave a TERM-resistant descendant alive', async () => {
  const t = tracked();
  let receive: (line: string) => void = () => {};
  const info = new Promise<string>((resolve) => {
    receive = resolve;
  });
  await t.processes.open(launch('leave-child'), { line: receive, lost: () => {} });
  const { childPid } = JSON.parse(await info) as { childPid: number };
  await t.closed;
  await new Promise((resolve) => setTimeout(resolve, 1200));
  try {
    expect(alive(childPid)).toBe(false);
  } finally {
    if (alive(childPid)) process.kill(childPid, 'SIGKILL');
    t.processes.close();
  }
});
