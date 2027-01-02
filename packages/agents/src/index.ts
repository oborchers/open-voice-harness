import type {
  AgentBackend,
  AgentId,
  AgentSubmission,
  AgentAcceptance,
  AgentStatus,
  AgentLaunch,
  AgentResult,
  AgentEvent,
  RequestAnswer,
  TaskText,
  TaskId,
} from '@ovh/core/contracts';

export class FakeAgent implements AgentBackend {
  readonly backendGen = 1;
  readonly capabilities = {
    steer: false,
    cancel: true,
    recovery: 'lost',
    permissions: false,
    inputRequests: false,
    protocolRevision: 'ovh.fake.v1',
    effectGuarantee: 'opaque',
    operationIdempotency: { submit: 'connection', steer: 'none', cancel: 'none', answer: 'none' },
  } as const;
  private readonly tasks = new Map<TaskId, 'accepted' | 'cancel_requested'>();
  private readonly keys = new Map<string, TaskId>();
  constructor(private readonly agent: AgentId) {}
  startAgent(_input: AgentLaunch): Promise<void> {
    return Promise.resolve();
  }
  attach(_agentId: AgentId, _reference: string): Promise<void> {
    return Promise.resolve();
  }
  subscribe(_listener: (event: AgentEvent) => void): () => void {
    return () => {};
  }
  steer(_taskId: TaskId, _prompt: TaskText): Promise<void> {
    return Promise.reject(new Error('Steering unavailable'));
  }
  result(taskId: TaskId): AgentResult {
    return { taskId, state: this.status(taskId), output: '' };
  }
  answerRequest(_answer: RequestAnswer): Promise<void> {
    return Promise.reject(new Error('No request'));
  }
  listAgents(): AgentId[] {
    return [this.agent];
  }
  submit(input: AgentSubmission): AgentAcceptance {
    if (input.agentId !== this.agent) throw new Error('Unknown agent');
    const taskId = this.keys.get(input.idempotencyKey) ?? input.taskId;
    this.tasks.set(taskId, this.tasks.get(taskId) ?? 'accepted');
    this.keys.set(input.idempotencyKey, taskId);
    return { state: 'accepted', taskId, startState: 'confirmed', backendSessionId: taskId };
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

export { AcpAgent, codexAcpVersion } from './acp';
export { ExternalAgent } from './external';
export { PullAgent } from './pull';
export { registerAgentTools, agentToolCatalog } from './tools';
export { agentDefinitions, typedDefinitions } from './generated/tools';
export type { DeskPort } from './desk';
export type { AgentToolService } from './tools';
export type { ArtifactToolPorts } from './artifact';

export { discoveringMcp } from './discovery';
export type { DiscoverableMcp } from './discovery';
export { BuiltinAgent } from './builtin';

export { AcpPool } from './acp-pool';
export { readAcpOptions } from './acp-options';
export { AgentSetupMissing, type AcpOptions } from './acp-session';
export { AcpAdmission } from './acp-admission';
export { matchChoice } from './model-match';

export { admittedAgent } from './admitted-agent';
export { runToolBatch, ToolOrder } from './tool-batch';
