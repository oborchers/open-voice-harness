import type {
  AgentBackend,
  ApprovalTargetResolver,
  AgentId,
  AgentLaunch,
  AgentSubmission,
  AgentAcceptance,
  AgentResult,
  AgentEvent,
  AgentProcess,
  Clock,
  Identity,
  Scheduler,
  TaskId,
  TaskText,
  RequestAnswer,
} from '@ovh/core/contracts';
import { AcpAgent } from './acp';
import { AcpAdmission } from './acp-admission';

type Member = {
  input: AgentSubmission;
  generation: number;
  epoch: number;
  phase: 'queued' | 'starting' | 'running' | 'settled';
  backend?: AcpAgent;
  result: AgentResult;
  remove: () => void;
  stop: () => void;
};

/** A fresh isolated ACP process per task, with no automatic replay or reattachment. */
export class AcpPool implements AgentBackend {
  backendGen = 0;
  readonly capabilities;
  private launch: AgentLaunch | undefined;
  private nextGeneration = 0;
  private readonly members = new Map<TaskId, Member>();
  private readonly keys = new Map<string, { fingerprint: string; acceptance: AgentAcceptance }>();
  private readonly requests = new Map<string, Member>();
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  constructor(
    private readonly ports: {
      approvalTarget?: ApprovalTargetResolver;
      agentId: AgentId;
      process: AgentProcess;
      clock: Clock;
      ids: Identity;
      scheduler: Scheduler;
      admission: AcpAdmission;
      admissionOwner?: string;
      ready?: (input: AgentSubmission) => boolean;
      maxConcurrentTasks?: number;
      queueLimit?: number;
    },
  ) {
    this.capabilities = {
      steer: false,
      cancel: true,
      permissions: true,
      inputRequests: true,
      recovery: 'lost',
      protocolRevision: 'acp.v1',
      effectGuarantee: 'opaque',
      maxConcurrentTasks: ports.maxConcurrentTasks ?? 2,
      operationIdempotency: { submit: 'connection', steer: 'none', cancel: 'none', answer: 'none' },
    } as const;
  }
  startAgent(input: AgentLaunch): Promise<void> {
    if (input.agentId !== this.ports.agentId) return Promise.reject(new Error('Unknown agent'));
    this.close();
    this.backendGen++;
    this.launch = input;
    return Promise.resolve();
  }
  listAgents(): AgentId[] {
    return this.launch ? [this.ports.agentId] : [];
  }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  attach(_id: AgentId, _reference: string): Promise<void> {
    return Promise.reject(new Error('ACP reattachment unavailable'));
  }
  steer(_id: TaskId, _prompt: TaskText): Promise<void> {
    return Promise.reject(new Error('ACP steering unavailable'));
  }
  submit(input: AgentSubmission): AgentAcceptance {
    if (!this.launch || input.agentId !== this.ports.agentId) throw new Error('Agent unavailable');
    const fingerprint = JSON.stringify([
      input.agentId,
      input.sessionId,
      input.prompt,
      input.attachments,
    ]);
    const prior = this.keys.get(input.idempotencyKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('Idempotency conflict');
      return prior.acceptance;
    }
    if (this.members.has(input.taskId)) throw new Error('Duplicate task ID');
    const member: Member = {
      input,
      generation: ++this.nextGeneration,
      epoch: this.backendGen,
      phase: 'queued',
      result: { taskId: input.taskId, state: 'queued', output: '' },
      remove: () => {},
      stop: () => {},
    };
    this.members.set(input.taskId, member);
    const acceptance: AgentAcceptance = {
      state: 'accepted',
      taskId: input.taskId,
      startState: 'queued',
      taskGeneration: member.generation,
    };
    this.keys.set(input.idempotencyKey, { fingerprint, acceptance });
    // Defer events until the caller has recorded the returned acceptance.
    void Promise.resolve().then(() => this.enqueue(member));
    return acceptance;
  }
  private enqueue(member: Member): void {
    if (member.phase !== 'queued') return;
    const waiting = [...this.members.values()].filter((item) => item.phase === 'queued');
    // Earlier accepted tasks enter admission first and may start immediately.
    if (waiting.indexOf(member) >= (this.ports.queueLimit ?? 20)) {
      member.result.rejectionCode = 'queue_capacity';
      this.settle(member, 'failed');
      return;
    }
    member.remove = this.ports.admission.enqueue(
      this.ports.admissionOwner ?? this,
      this.capabilities.maxConcurrentTasks,
      (release) => {
        void this.begin(member, release);
      },
      () => this.ports.ready?.(member.input) ?? true,
    );
    if (member.phase === 'queued') this.emit(member, { type: 'queued' });
  }
  private async begin(member: Member, release: () => void): Promise<void> {
    member.phase = 'starting';
    member.result.state = 'starting';
    this.emit(member, { type: 'starting' });
    const backend = new AcpAgent({
      ...this.ports,
      process: {
        open: async (launch, events) => {
          try {
            const channel = await this.ports.process.open(launch, events);
            if (channel.closed) void channel.closed.then(release, release);
            return {
              ...channel,
              close: () => {
                channel.close();
                if (!channel.closed) release();
              },
            };
          } catch (error) {
            release();
            throw error;
          }
        },
      },
    });
    member.backend = backend;
    backend.subscribe((event) => this.receive(member, event));
    member.stop = this.ports.scheduler.after(this.launch!.startTimeoutMs ?? 30_000, () => {
      if (member.phase === 'starting') this.settle(member, 'failed');
    });
    try {
      await backend.startAgent(this.launch!);
      if (member.phase !== 'starting') {
        backend.close();
        return;
      }
      member.phase = 'running';
      const accepted = backend.submit(member.input);
      if (member.phase === 'running') {
        member.result = backend.result(member.input.taskId);
        this.emit(member, { type: 'progress', backendSessionId: accepted.backendSessionId! });
      }
    } catch {
      this.failStart(member);
    } finally {
      member.stop();
    }
  }
  private failStart(member: Member): void {
    if (member.phase !== 'settled') this.settle(member, 'failed');
  }
  private receive(member: Member, event: AgentEvent): void {
    if (member.phase === 'settled' || member.epoch !== this.backendGen) return;
    if (event.request) {
      this.requests.set(event.request.requestId, member);
      event = { ...event, request: { ...event.request, backendGen: member.epoch } };
    }
    member.result = member.backend!.result(member.input.taskId);
    if (['lost', 'completed', 'failed'].includes(event.type)) {
      this.settle(member, member.result.state, event);
    } else this.emit(member, event);
  }
  private settle(member: Member, state: AgentResult['state'], event?: AgentEvent): void {
    member.phase = 'settled';
    member.result = { ...member.result, state, taskGeneration: member.generation };
    if (member.result.activity)
      member.result.activity.freshness = state === 'unknown' ? 'unknown' : 'historical';
    member.remove();
    member.stop();
    for (const [id, owner] of this.requests) if (owner === member) this.requests.delete(id);
    this.emit(member, {
      ...event,
      type:
        event?.type ?? (state === 'unknown' ? 'lost' : state === 'failed' ? 'failed' : 'completed'),
      state,
      output: member.result.output,
      ...(member.result.rejectionCode ? { rejectionCode: member.result.rejectionCode } : {}),
    });
    member.backend?.close();
  }
  private emit(member: Member, event: Partial<AgentEvent> & Pick<AgentEvent, 'type'>): void {
    this.listeners.forEach((listener) =>
      listener({
        ...event,
        agentId: this.ports.agentId,
        taskId: member.input.taskId,
        backendGen: member.epoch,
        taskGeneration: member.generation,
      }),
    );
  }
  status(taskId: TaskId): AgentResult['state'] {
    return this.result(taskId).state;
  }
  result(taskId: TaskId): AgentResult {
    const member = this.members.get(taskId);
    if (!member) return { taskId, state: 'unknown', output: '' };
    return {
      ...(member.phase === 'running' ? member.backend!.result(taskId) : member.result),
      taskGeneration: member.generation,
    };
  }
  cancel(taskId: TaskId): 'requested' {
    const member = this.members.get(taskId);
    if (member?.phase === 'running') member.backend!.cancel(taskId);
    else if (member && member.phase !== 'settled') this.settle(member, 'cancelled');
    return 'requested';
  }
  async answerRequest(answer: RequestAnswer): Promise<void> {
    const member = this.requests.get(answer.requestId);
    if (!member || member.phase !== 'running') throw new Error('Request is not open');
    await member.backend!.answerRequest(answer);
    this.requests.delete(answer.requestId);
  }
  close(): void {
    this.launch = undefined;
    for (const member of this.members.values()) member.remove();
    for (const member of this.members.values()) {
      if (member.phase === 'running') member.result = member.backend!.result(member.input.taskId);
      if (member.phase !== 'settled') this.settle(member, 'unknown');
    }
  }
}
