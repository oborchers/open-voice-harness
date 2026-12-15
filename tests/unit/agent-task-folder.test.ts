import { expect, test } from 'bun:test';
import type { Task } from '@ovh/core/contracts';
import { resumeAgentTask, selectFolder } from '../../packages/core/src/agent-task-folder';
import { scriptedAgent, submission } from './agent-helper';

test('folder selection refuses a backend that does not resolve local folders', () => {
  expect(selectFolder(undefined)).toBeUndefined();
  expect(() => selectFolder(undefined, 'website')).toThrow('available for local ACP');
});

test('older ACP records inherit the configured folder, but an active session cannot be continued', () => {
  const { backend } = scriptedAgent();
  const legacy: Task = {
    id: submission.taskId,
    sessionId: submission.sessionId,
    conversationId: submission.conversationId,
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Run tests',
      principal: 'fixture',
      backendSessionId: 'legacy-session',
      finishedAt: '2026-01-01T00:00:00Z',
    },
  };
  const existing = { name: 'worker', owner: undefined, target: { backend, principal: 'fixture' } };
  expect(resumeAgentTask(legacy, existing)).toEqual({
    reference: 'legacy-session',
    workingFolder: undefined,
  });

  const withFolder = {
    ...existing,
    target: {
      ...existing.target,
      workingFolders: () => ({ selection: 'resolved', workingFolder: '/workspace' }) as const,
    },
  };
  expect(resumeAgentTask(legacy, withFolder)).toEqual({
    reference: 'legacy-session',
    workingFolder: '/workspace',
  });
  expect(() => resumeAgentTask({ ...legacy, state: 'running' }, withFolder)).toThrow(
    'ACP session cannot be continued',
  );
});
