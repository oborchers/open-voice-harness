import { expect, test } from 'bun:test';
import { ExternalAgent } from '@ovh/agents';
import { AgentTasks, taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue } from '@ovh/core/contracts';
import { agentId, flush } from './agent-helper';
import { messagesFixture } from './messages-fixture';

for (const closeBeforeFailure of [false, true]) {
  test(`late request timeout failure preserves cancellation and audits only an open runtime (${closeBeforeFailure})`, async () => {
    const f = messagesFixture();
    const answer = Promise.withResolvers<JsonValue>();
    const answers: JsonValue[] = [];
    const backend = new ExternalAgent({
      agentId,
      scheduler: f.scheduler,
      operations: {
        submit: 'submit',
        status: 'status',
        result: 'result',
        cancel: 'cancel',
        answer: 'answer',
      },
      call: {
        invoke(name, input) {
          if (name === 'answer') {
            answers.push(input);
            return answer.promise;
          }
          return Promise.resolve({ state: name === 'submit' ? 'accepted' : 'running', output: '' });
        },
      },
    });
    const agents = new AgentTasks({ ...f, startFailure: '' });
    try {
      agents.register('worker', agentId, backend, () => backend.attach(agentId, 'external'));
      await agents.start('worker');
      const { taskId } = agents.submit('worker', taskText('Run checks'), 'late-request');
      await flush();
      await agents.cancel(taskId);
      const requestId = parseId('req', f.ids.next('req'));
      backend.accept({
        agentId,
        taskId,
        backendGen: backend.backendGen,
        type: 'request',
        request: {
          requestId,
          taskId,
          source: 'external',
          correlationId: 'late-request',
          kind: 'input',
          question: 'Continue?',
          options: [],
          details: {},
        },
      });
      expect(answers).toEqual([{ session: 'external', answer: { requestId, outcome: 'timeout' } }]);
      expect(f.inputs.list()).toEqual([]);
      expect(agents.result(taskId).state).toBe('cancel_requested');
      if (closeBeforeFailure) agents.close();
      const before = f.store.watermark();
      const state = f.store.record(taskId)?.state;
      answer.reject(new Error('Answer outcome unavailable'));
      await flush();
      await flush();
      expect(f.store.record(taskId)?.state).toBe(state);
      expect(answers).toHaveLength(1);
      const events = f.store.events(before);
      expect(events.map(({ type }) => type)).toEqual(
        closeBeforeFailure ? [] : ['request.cancel_unknown'],
      );
      if (!closeBeforeFailure) expect(events[0]?.data).toEqual({ requestId });
    } finally {
      agents.close();
      f.close();
    }
  });
}
