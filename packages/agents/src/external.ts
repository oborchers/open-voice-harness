import { InputError } from '@ovh/core/contracts';
import type {
  AgentBackend,
  McpCall,
  AgentId,
  AgentLaunch,
  AgentSubmission,
  AgentAcceptance,
  AgentResult,
  AgentEvent,
  AgentStatus,
  JsonValue,
  TaskText,
  RequestAnswer,
  TaskId,
  Scheduler,
} from '@ovh/core/contracts';
import { object, text } from './rpc';

/** Each operation maps to one configured MCP tool. Arguments are fixed, not a workflow language. */
export class ExternalAgent implements AgentBackend {
  readonly capabilities;
  backendGen = 0;
  private reference = '';
  private readonly tasks = new Map<TaskId, AgentResult>();
  private readonly keys = new Map<string, { fingerprint: string; value: AgentAcceptance }>();
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  constructor(
    private readonly ports: {
      agentId: AgentId;
      call: McpCall;
      operations: { [key: string]: string };
      scheduler: Scheduler;
      timeoutMs?: number;
    },
  ) {
    const ops = ports.operations;
    this.capabilities = {
      steer: !!ops['steer'],
      cancel: !!ops['cancel'],
      permissions: !!ops['answer'],
      inputRequests: !!ops['answer'],
      recovery: 'reattach',
      protocolRevision: 'ovh.mcp-mapping.v1',
      effectGuarantee: 'opaque',
      operationIdempotency: { submit: 'connection', steer: 'none', cancel: 'none', answer: 'none' },
    } as const;
  }
  listAgents(): AgentId[] {
    return this.reference ? [this.ports.agentId] : [];
  }
  startAgent(_input: AgentLaunch): Promise<void> {
    return Promise.reject(new Error('External session must be attached'));
  }
  attach(agentId: AgentId, reference: string): Promise<void> {
    if (agentId !== this.ports.agentId || !reference.trim())
      return Promise.reject(new Error('Unknown external session'));
    this.close();
    this.reference = reference;
    this.backendGen++;
    return Promise.resolve();
  }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private invoke(
    operation: string,
    args: { [key: string]: JsonValue },
    attachmentSubmission = false,
  ): Promise<JsonValue> {
    const name = this.ports.operations[operation];
    if (!name || !this.reference)
      return Promise.reject(new Error('External operation unavailable'));
    return new Promise((resolve, reject) => {
      const cancel = this.ports.timeoutMs
        ? this.ports.scheduler.after(this.ports.timeoutMs, () =>
            reject(new Error('External operation timed out')),
          )
        : () => {};
      void this.ports.call
        .invoke(
          name,
          { session: this.reference, ...args },
          undefined,
          attachmentSubmission ? { attachmentSubmission: true } : undefined,
        )
        .then(
          (value) => {
            cancel();
            resolve(value);
          },
          (error: unknown) => {
            cancel();
            reject(error instanceof Error ? error : new Error('External operation failed'));
          },
        );
    });
  }
  async submit(input: AgentSubmission): Promise<AgentAcceptance> {
    if (input.agentId !== this.ports.agentId) throw new Error('Unknown agent');
    const fingerprint = JSON.stringify([
      input.agentId,
      input.sessionId,
      input.prompt,
      input.attachments,
    ]);
    const previous = this.accepted(input.idempotencyKey, fingerprint);
    if (previous) return previous;
    const args = this.submitArgs(input);
    if (input.attachments?.length) await this.validateAttachments(args);
    const concurrent = this.accepted(input.idempotencyKey, fingerprint);
    if (concurrent) return concurrent;
    // Record before the network effect. An uncertain submit is never repeated automatically.
    const value: AgentAcceptance = {
      state: 'accepted',
      taskId: input.taskId,
      startState: 'starting',
    };
    const generation = this.backendGen;
    this.keys.set(input.idempotencyKey, { fingerprint, value });
    this.tasks.set(input.taskId, { taskId: input.taskId, state: 'accepted', output: '' });
    try {
      const result = object(await this.invoke('submit', args, args['attachments'] !== undefined));
      if (result['state'] !== 'accepted') throw new Error('Unexpected submit response');
      if (generation !== this.backendGen) return value;
      const sessionId = result['sessionId'];
      if (
        sessionId !== undefined &&
        (typeof sessionId !== 'string' || !sessionId.trim() || sessionId !== this.reference)
      )
        throw new Error('Unexpected external session');
      value.startState = sessionId === undefined ? 'unconfirmed' : 'confirmed';
      if (typeof sessionId === 'string') value.backendSessionId = sessionId;
    } catch {
      this.accept({
        type: 'lost',
        agentId: input.agentId,
        taskId: input.taskId,
        backendGen: generation,
      });
    }
    return value;
  }
  private submitArgs(input: AgentSubmission): { [key: string]: JsonValue } {
    const args: { [key: string]: JsonValue } = {
      taskId: input.taskId,
      prompt: input.prompt,
      idempotencyKey: input.idempotencyKey,
    };
    if (input.attachments?.length) {
      args['attachments'] = input.attachments.map(({ attachment, data, external }) => ({
        attachment: { ...attachment },
        data,
        external: {
          id: external.id,
          source: external.source,
          kind: external.kind,
          time: external.time,
          text: external.text,
        },
      }));
    }
    return args;
  }
  private accepted(key: string, fingerprint: string): AgentAcceptance | undefined {
    const prior = this.keys.get(key);
    if (prior && prior.fingerprint !== fingerprint) throw new Error('Idempotency conflict');
    return prior?.value;
  }
  private async validateAttachments(args: { [key: string]: JsonValue }): Promise<void> {
    const tool = this.ports.operations['submit'];
    if (
      tool &&
      (await this.ports.call.accepts?.(tool, { session: this.reference, ...args })) === false
    )
      throw new InputError('The configured MCP task tool cannot accept these attachments');
  }
  async status(taskId: TaskId): Promise<AgentStatus> {
    const cached = this.cached(taskId);
    if (!this.reference && ['completed', 'failed', 'cancelled'].includes(cached.state))
      return cached.state;
    try {
      const status = text(object(await this.invoke('status', { taskId }))['state']);
      if (knownState(status)) {
        const state = status;
        this.tasks.set(taskId, { ...this.cached(taskId), state });
        return state;
      }
    } catch {
      /* Missing session or lost response leaves the outcome unknown. */
    }
    this.accept({ type: 'lost', agentId: this.ports.agentId, taskId, backendGen: this.backendGen });
    return 'unknown';
  }
  private cached(taskId: TaskId): AgentResult {
    return this.tasks.get(taskId) ?? { taskId, state: 'unknown', output: '' };
  }
  async result(taskId: TaskId): Promise<AgentResult> {
    if (!this.reference || !this.tasks.has(taskId)) return this.cached(taskId);
    try {
      const value = object(await this.invoke('result', { taskId }));
      if (typeof value['output'] !== 'string') throw new Error('Unexpected result');
      const state = value['state'];
      if (state !== undefined && !knownState(state)) throw new Error('Unexpected result state');
      const result = {
        ...this.cached(taskId),
        ...(knownState(state) ? { state } : {}),
        output: value['output'],
      };
      this.tasks.set(taskId, result);
      return result;
    } catch {
      this.accept({
        type: 'lost',
        agentId: this.ports.agentId,
        taskId,
        backendGen: this.backendGen,
      });
      return this.cached(taskId);
    }
  }
  async cancel(taskId: TaskId): Promise<'requested'> {
    await this.invoke('cancel', { taskId });
    const task = this.tasks.get(taskId);
    if (task && !['completed', 'failed', 'cancelled'].includes(task.state))
      task.state = 'cancel_requested';
    return 'requested';
  }
  async steer(taskId: TaskId, prompt: TaskText): Promise<void> {
    await this.invoke('steer', { taskId, prompt });
  }
  async answerRequest(answer: RequestAnswer): Promise<void> {
    await this.invoke('answer', { answer: { ...answer } });
  }
  /** Authenticated notify ingress supplies events with the generation established by attach. */
  accept(event: AgentEvent): void {
    if (
      event.agentId !== this.ports.agentId ||
      event.backendGen !== this.backendGen ||
      !this.tasks.has(event.taskId)
    )
      return;
    const task = this.cached(event.taskId);
    if (['completed', 'failed', 'cancelled'].includes(task.state)) return;
    const previous = task.state;
    task.state =
      event.type === 'lost'
        ? 'unknown'
        : event.type === 'request'
          ? 'waiting_input'
          : event.type === 'progress'
            ? 'running'
            : (event.state ?? event.type);
    if (previous === 'cancel_requested' && (event.type === 'progress' || event.type === 'request'))
      task.state = previous;
    if (event.output !== undefined) task.output = event.output;
    this.listeners.forEach((listener) => listener(event));
  }
  close(): void {
    for (const [taskId, task] of this.tasks) {
      if (['completed', 'failed', 'cancelled'].includes(task.state)) continue;
      this.accept({
        type: 'lost',
        agentId: this.ports.agentId,
        taskId,
        backendGen: this.backendGen,
      });
    }
    this.reference = '';
  }
}

function knownState(value: unknown): value is AgentStatus {
  return (
    typeof value === 'string' &&
    [
      'accepted',
      'starting',
      'running',
      'waiting_input',
      'cancel_requested',
      'completed',
      'failed',
      'cancelled',
      'unknown',
    ].includes(value)
  );
}
