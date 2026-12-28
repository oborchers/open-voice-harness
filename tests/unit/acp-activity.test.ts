import { expect, test } from 'bun:test';
import { AcpActivity } from '../../packages/agents/src/acp-activity';
import { clock } from './helpers';
import { scriptedAgent, launch, submission, timers, taskId } from './agent-helper';
import asyncClaude from '../fixtures/acp-activity/claude-async.json';
import codexPlan from '../fixtures/acp-activity/codex-plan.json';

function projection() {
  const timer = timers();
  const emitted: unknown[] = [];
  const activity = new AcpActivity({
    clock,
    scheduler: timer.scheduler,
    emit: (value) => emitted.push(value),
  });
  return { timer, emitted, activity };
}

test('partial calls, bounded active preference, complete plan replacement and no raw outputs', () => {
  const { activity, timer, emitted } = projection();
  expect(activity.snapshot()).toBeUndefined();
  activity.update({ sessionUpdate: 'unknown' });
  expect(emitted).toEqual([]);
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'missing',
    title: 'Search',
    kind: 'search',
  });
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'missing',
    status: 'in_progress',
  });
  expect(activity.snapshot()?.toolCalls[0]).toMatchObject({
    title: 'Search',
    kind: 'search',
    status: 'in_progress',
  });
  for (let i = 0; i < 40; i++)
    activity.update({
      sessionUpdate: 'tool_call',
      toolCallId: `done-${i}`,
      title: 'x'.repeat(500),
      status: 'completed',
      rawOutput: 'MUST NOT STORE',
    });
  activity.update({
    sessionUpdate: 'plan',
    entries: Array.from({ length: 40 }, () => ({
      content: 'p'.repeat(500),
      priority: 'high',
      status: 'in_progress',
    })),
  });
  expect(activity.snapshot()).toMatchObject({ truncated: true });
  expect(activity.snapshot()?.toolCalls).toHaveLength(32);
  expect(activity.snapshot()?.toolCalls.some((call) => call.toolCallId === 'missing')).toBe(true);
  expect(activity.snapshot()?.plan).toHaveLength(32);
  expect(activity.snapshot()?.plan[0]?.content).toHaveLength(240);
  expect(JSON.stringify(activity.snapshot())).not.toContain('MUST NOT STORE');
  activity.update({ sessionUpdate: 'plan', entries: [] });
  expect(activity.snapshot()?.plan).toEqual([]);
  activity.update({ sessionUpdate: 'plan', entries: false });
  activity.update({ sessionUpdate: 'tool_call', toolCallId: 'x'.repeat(201) });
  timer.fireAfter(500);
  expect(activity.snapshot()?.toolCalls).toHaveLength(32);
  activity.close();
});

test('Claude free background replay never mistakes launch completion for child completion', () => {
  const { activity } = projection();
  for (const update of asyncClaude) activity.update(update);
  expect(activity.snapshot()?.toolCalls.find((call) => call.name === 'Agent')).toMatchObject({
    status: 'completed',
    background: true,
    isSubagent: true,
  });
  expect(activity.snapshot()?.subagents).toMatchObject([{ status: 'running' }]);
  activity.close();
});

test('Codex child state comes from structured evidence and not completed spawn/wait operations', () => {
  const { activity } = projection();
  activity.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'fake',
    title: 'spawnAgent',
    status: 'completed',
  });
  expect(activity.snapshot()?.subagents).toEqual([]);
  activity.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'spawn',
    title: 'spawnAgent',
    status: 'completed',
    rawInput: {
      senderThreadId: 'root',
      receiverThreadIds: ['child'],
      agentsStates: { child: { status: 'running', message: null } },
    },
  });
  expect(activity.snapshot()?.subagents).toEqual([
    { id: 'child', title: 'child', status: 'running' },
  ]);
  activity.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'wait',
    title: 'wait',
    status: 'completed',
    rawInput: {
      senderThreadId: 'root',
      receiverThreadIds: ['child'],
      agentsStates: { child: { status: 'completed', message: 'do not retain' } },
    },
  });
  expect(activity.snapshot()?.subagents[0]?.status).toBe('completed');
  activity.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'activity',
    title: 'Start subagent research',
    status: 'completed',
    rawInput: { agentThreadId: 'other', agentPath: '/root/research', activityKind: 'started' },
  });
  expect(activity.snapshot()?.subagents.find((child) => child.id === 'other')?.status).toBe(
    'running',
  );
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'activity',
    rawInput: { agentThreadId: 'other', agentPath: '/root/research', activityKind: 'interacted' },
  });
  expect(activity.snapshot()?.subagents.find((child) => child.id === 'other')?.status).toBe(
    'running',
  );
  for (const update of codexPlan) activity.update(update);
  expect(activity.snapshot()?.plan.map((step) => step.status)).toEqual([
    'completed',
    'in_progress',
  ]);
  activity.close();
});

test('ACP activity is scoped to the task and session, flushed on loss and cannot leak from stale channels', async () => {
  const peer = scriptedAgent();
  await peer.backend.startAgent(launch);
  peer.backend.submit(submission);
  peer.receive({
    method: 'session/update',
    params: { sessionId: 'foreign', update: { sessionUpdate: 'tool_call', toolCallId: 'bad' } },
  });
  expect(peer.backend.result(taskId).activity).toBeUndefined();
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'good',
    title: 'Before',
    status: 'in_progress',
  });
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'good', title: 'Last' });
  const stale = peer.channels[0]!;
  stale.events.lost();
  expect(peer.backend.result(taskId)).toMatchObject({
    state: 'unknown',
    activity: { freshness: 'unknown', toolCalls: [{ title: 'Last' }] },
  });
  await peer.backend.startAgent(launch);
  peer.backend.submit({
    ...submission,
    idempotencyKey: 'next',
    taskId: ('task_' + '4'.repeat(26)) as typeof taskId,
  });
  stale.events.line(
    JSON.stringify({
      method: 'session/update',
      params: { sessionId: 'backend-session', update: { sessionUpdate: 'plan', entries: [] } },
    }),
  );
  expect(peer.backend.result(('task_' + '4'.repeat(26)) as typeof taskId).activity).toBeUndefined();
  peer.backend.close();
});

test('Codex child observations cover pending, failed, cancelled and unknown without retaining messages', () => {
  const { activity, timer } = projection();
  const states: Record<string, { status: string; message: string }> = {};
  for (const status of ['pendingInit', 'errored', 'interrupted', 'shutdown', 'notFound', 'future'])
    states[status] = { status, message: 'not journaled' };
  states['x'.repeat(201)] = { status: 'running', message: '' };
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'wait',
    rawInput: {
      senderThreadId: 'root',
      receiverThreadIds: Object.keys(states),
      agentsStates: states,
    },
  });
  expect(activity.snapshot()?.subagents.map((child) => child.status)).toEqual([
    'pending',
    'failed',
    'cancelled',
    'cancelled',
    'unknown',
    'unknown',
  ]);
  for (const kind of ['interrupted', 'completed'])
    activity.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'life',
      rawInput: { agentThreadId: 'child', agentPath: '/root/child', activityKind: kind },
    });
  expect(activity.snapshot()?.subagents.find((child) => child.id === 'child')?.status).toBe(
    'completed',
  );
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'root',
    rawInput: { agentThreadId: 'root', agentPath: '/root', activityKind: 'started' },
  });
  expect(activity.snapshot()?.subagents.some((child) => child.id === 'root')).toBe(false);
  for (let i = 0; i < 40; i++)
    activity.update({
      sessionUpdate: 'tool_call',
      toolCallId: `child-${i}`,
      name: 'Task',
      status: 'in_progress',
    });
  expect(activity.snapshot()?.subagents).toHaveLength(32);
  expect(activity.snapshot()?.truncated).toBe(true);
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'child-39',
    _meta: { claudeCode: { toolName: 'Task' } },
    title: 'Updated child',
  });
  activity.update({ sessionUpdate: 'tool_call_update', toolCallId: 'child-39', status: 'failed' });
  timer.fireAfter(500);
  activity.close();
});

test('obvious credentials are masked before status titles and plans enter task storage', async () => {
  const peer = scriptedAgent();
  const credential = 'synthetic' + 'CredentialValue';
  try {
    await peer.backend.startAgent(launch);
    peer.backend.submit(submission);
    peer.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'secret-title',
      title: `curl /project/config -H "Authorization: Bearer ${credential}" --token ${credential} key=${credential} api_key='${credential}'`,
      status: 'in_progress',
    });
    peer.update({
      sessionUpdate: 'plan',
      entries: [{ content: `Use Bearer ${credential}`, priority: 'high', status: 'pending' }],
    });
    expect(JSON.stringify(peer.backend.result(taskId).activity)).not.toContain(credential);
    expect(peer.backend.result(taskId).activity?.toolCalls[0]?.title).toContain('/project/config');
    expect(peer.backend.result(taskId).activity?.toolCalls[0]?.title).toContain('[redacted]');
    await peer.finish();
    expect(JSON.stringify(peer.events)).not.toContain(credential);
  } finally {
    peer.backend.close();
  }
});

test('only a failed call keeps its text, masked and bounded', () => {
  const { activity } = projection();
  const content = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }];
  const call = (toolCallId: string) =>
    activity.snapshot()?.toolCalls.find((entry) => entry.toolCallId === toolCallId);
  activity.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'start',
    title: 'mcp__example__startup',
    status: 'failed',
    content: content('The example MCP server is not logged in'),
  });
  expect(call('start')?.failureReason).toBe('The example MCP server is not logged in');
  activity.update({ sessionUpdate: 'tool_call_update', toolCallId: 'start', title: 'Start' });
  expect(call('start')?.failureReason).toBe('The example MCP server is not logged in');
  activity.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'run',
    status: 'in_progress',
    content: content('MUST NOT STORE'),
  });
  expect(call('run')).not.toHaveProperty('failureReason');
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'run',
    status: 'failed',
    content: [{ type: 'diff', path: '/a', newText: 'MUST NOT STORE' }],
  });
  expect(call('run')).not.toHaveProperty('failureReason');
  expect(activity.snapshot()?.truncated).toBe(false);
  activity.update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'run',
    content: content('token=synthetic-value ' + 'x'.repeat(500)),
  });
  expect(call('run')?.failureReason).toStartWith('token=[redacted] xxx');
  expect(call('run')?.failureReason).toHaveLength(240);
  expect(activity.snapshot()?.truncated).toBe(true);
  expect(JSON.stringify(activity.snapshot())).not.toContain('MUST NOT STORE');
  activity.update({ sessionUpdate: 'tool_call_update', toolCallId: 'run', status: 'completed' });
  expect(call('run')).not.toHaveProperty('failureReason');
  activity.close();
});
