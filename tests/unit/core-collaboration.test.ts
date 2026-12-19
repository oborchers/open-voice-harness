import { expect, test } from 'bun:test';
import { AgentTasks, conversationId, taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Task } from '@ovh/core/contracts';
import {
  agentCallTranscript,
  agentTranscript,
} from '../../packages/core/src/agent-task/transcript';
import { agentId, scriptedAgent, launch, flush } from './agent-helper';
import { messagesFixture } from './messages-fixture';

// Exercise the extracted transcript module's optional metadata independently of tool transcripts.
test('agent transcripts preserve steering identity and distinguish result output from its error', () => {
  const sessionId = parseId('ses', 'ses_00000000000000000000000001');
  const record: Task = {
    id: parseId('task', 'task_00000000000000000000000001'),
    sessionId,
    conversationId: conversationId(sessionId),
    state: 'failed',
    data: {
      agent: 'worker',
      title: 'Run checks',
      workingFolder: '/project',
      output: 'Partial report',
      startError: 'The worker stopped',
    },
  };
  const callId = parseId('call', 'call_00000000000000000000000001');
  expect(agentCallTranscript(record, 'agent_steer', 'Continue', callId)).toEqual({
    role: 'agent',
    origin: 'agent',
    hearing: 'received',
    text: '',
    taskId: record.id,
    toolEvent: {
      kind: 'agent_call',
      source: 'worker',
      title: 'Run checks',
      workingFolder: '/project',
      tool: 'agent_steer',
      callId,
      state: 'completed',
      detail: 'Continue',
    },
  });
  expect(agentTranscript(record, 'running')).toMatchObject({
    taskId: record.id,
    hearing: 'uncertain',
    text: 'Partial report',
    toolEvent: { workingFolder: '/project', detail: 'The worker stopped' },
  });
});

test('reconstructed agent service leaves a linked question open and answerable', async () => {
  const f = messagesFixture();
  let agents: AgentTasks | undefined;
  try {
    const question = f.messages.ask({
      sender: 'worker',
      question: 'Which branch?',
      idempotency_key: 'linked-question',
    });
    const requestId = f.inputs.list()[0]!.requestId;
    const before = f.store.watermark();
    agents = new AgentTasks({ ...f, startFailure: '' });
    expect(f.store.record(requestId)?.state).toBe('open');
    expect(f.store.watermark()).toBe(before);
    await f.messages.answer(question.message.id, 'Use main');
    expect(f.store.record(requestId)?.state).toBe('resolved');
    expect(f.messages.get(question.message.id).details.answer?.text).toBe('Use main');
  } finally {
    agents?.close();
    f.close();
  }
});

test('a historical task without outcome evidence does not invent an inbox read revision', async () => {
  const f = messagesFixture();
  let agents: AgentTasks | undefined;
  try {
    const script = scriptedAgent();
    agents = new AgentTasks({ ...f, startFailure: '' });
    agents.register('worker', agentId, script.backend, () => script.backend.startAgent(launch));
    await agents.start('worker');
    const { taskId } = agents.submit('worker', taskText('Earlier work'), 'historical');
    await flush();
    await script.finish();
    expect(agents.result(taskId).state).toBe('completed');
    // Model a retained task whose earlier transcript is no longer available.
    f.db.query('DELETE FROM transcript WHERE session_id=?').run(f.sessionId);
    const before = f.store.watermark();
    expect(await agents.fetchResult(taskId, true)).toMatchObject({ taskId, state: 'completed' });
    expect(f.store.watermark()).toBe(before);
    expect(f.db.query('SELECT * FROM inbox_read_preferences').all()).toEqual([]);
  } finally {
    agents?.close();
    f.close();
  }
});
