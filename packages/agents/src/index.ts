import type {
  AgentBackend,
  AgentId,
  AgentSubmission,
  AgentAcceptance,
  AgentStatus,
  TaskId,
} from '@ovh/core/contracts';

export class FakeAgent implements AgentBackend {
  readonly capabilities = {
    steer: false,
    cancel: true,
    recovery: 'lost',
    permissions: false,
    inputRequests: false,
    protocolRevision: 'ovh.fake.v1',
  } as const;
  private readonly tasks = new Map<TaskId, 'accepted' | 'cancel_requested'>();
  private readonly keys = new Map<string, TaskId>();
  constructor(private readonly agent: AgentId) {}
  listAgents(): AgentId[] {
    return [this.agent];
  }
  submit(input: AgentSubmission): AgentAcceptance {
    if (input.agentId !== this.agent) throw new Error('Unknown agent');
    const taskId = this.keys.get(input.idempotencyKey) ?? input.taskId;
    this.tasks.set(taskId, this.tasks.get(taskId) ?? 'accepted');
    this.keys.set(input.idempotencyKey, taskId);
    return { state: 'accepted', taskId };
  }
  status(taskId: TaskId): AgentStatus {
    return this.tasks.get(taskId) ?? 'unknown';
  }
  cancel(taskId: TaskId): 'requested' {
    if (this.tasks.has(taskId)) this.tasks.set(taskId, 'cancel_requested');
    return 'requested';
  }
  close(): void {
    this.tasks.clear();
    this.keys.clear();
  }
}
