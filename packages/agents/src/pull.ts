import type {
  AgentAcceptance,
  AgentBackend,
  AgentEvent,
  AgentId,
  AgentResult,
  AgentStatus,
  RequestAnswer,
  TaskId,
} from '@ovh/core/contracts';

/**
 * An agent without a process: a session takes its tasks and reports the results. The task service
 * keeps the whole state of such a task, so nothing here submits, observes or steers one.
 */
export class PullAgent implements AgentBackend {
  readonly backendGen = 1;
  readonly capabilities = {
    steer: false,
    cancel: true,
    recovery: 'reattach',
    permissions: false,
    inputRequests: false,
    protocolRevision: 'ovh.pull.v1',
    effectGuarantee: 'opaque',
    operationIdempotency: { submit: 'none', steer: 'none', cancel: 'none', answer: 'none' },
  } as const;
  constructor(private readonly agent: AgentId) {}
  startAgent(): Promise<void> {
    return Promise.resolve();
  }
  attach(): Promise<void> {
    return Promise.resolve();
  }
  listAgents(): AgentId[] {
    return [this.agent];
  }
  subscribe(_listener: (event: AgentEvent) => void): () => void {
    return () => {};
  }
  submit(): AgentAcceptance {
    throw new Error('A session takes these tasks itself');
  }
  steer(): Promise<void> {
    return Promise.reject(new Error('Steering unavailable'));
  }
  status(_taskId: TaskId): AgentStatus {
    return 'unknown';
  }
  result(taskId: TaskId): AgentResult {
    return { taskId, state: 'unknown', output: '' };
  }
  answerRequest(_answer: RequestAnswer): Promise<void> {
    return Promise.reject(new Error('No request'));
  }
  cancel(): 'requested' {
    return 'requested';
  }
  close(): void {}
}
