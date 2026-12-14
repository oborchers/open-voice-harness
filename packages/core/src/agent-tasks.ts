import {
  asText,
  eventState,
  freshness,
  observedState,
  protectedState,
  silence,
  startLoss,
  taskMetadata,
  terminal,
  usageData,
  usageFields,
} from './agent-task-metadata';
import { requestCancellation } from './agent-cancellation';
import type { CancellationPresentation } from './agent-cancellation';
import { conversationId, taskTitle } from './backend-contracts';
import { askMessageForRequest } from './messages';
import { InputError, parseId } from './contracts';
import type {
  AgentAcceptance,
  AgentBackend,
  AgentEvent,
  AgentId,
  AgentResult,
  AgentTaskPage,
  PendingInput,
  AttentionSignal,
  Clock,
  Identity,
  JsonValue,
  TaskText,
  SessionId,
  Task,
  TaskId,
  Scheduler,
} from './contracts';
import { Conflict, type Store } from './store';
import type { PendingInputs } from './pending-input';
import { parseAgentEvent } from './validation';
import { activityData } from './agent-presentation';
import { resolveAgentAttachments } from './agent-attachments';
import { agentCallTranscript } from './tool-transcript';

type StoredTaskResult = AgentResult & Pick<Task['data'], 'agent' | 'title'>;

type Target = {
  id: AgentId;
  backend: AgentBackend;
  connect: () => Promise<void>;
  connection?: Promise<void>;
  ready: boolean;
  principal: string;
  startTimeoutMs: number;
  unsubscribe: () => void;
};
export class AgentTasks {
  private readonly targets = new Map<string, Target>();
  private closed = false;
  private readonly starts = new Map<TaskId, () => void>();
  constructor(
    private readonly ports: {
      store: Store;
      sessionId: SessionId;
      clock: Clock;
      ids: Identity;
      inputs: PendingInputs;
      attention: AttentionSignal;
      principal?: (name: string) => string;
      scheduler: Scheduler;
      startFailure: string;
      cancellation?: CancellationPresentation;
      silenceNotice?: string;
      queuedNotice?: string;
      attachments?: (
        ids: import('./contracts').AttachmentId[],
      ) => import('./contracts').AttachmentContent[];
    },
  ) {
    const snapshot = ports.store.snapshot(ports.sessionId);
    for (const task of snapshot.tasks) {
      if (task.state === 'unknown') continue;
      ports.store.putRecord({
        ...task,
        state: 'unknown',
        data: {
          ...task.data,
          ...activityData({ activity: task.data['activity'] }, 'unknown'),
          noticePending: true,
        },
      });
    }
    for (const request of snapshot.requests)
      if (!askMessageForRequest(ports.store, request))
        ports.store.putRecord({ ...request, state: 'expired' });
  }
  register(
    name: string,
    id: AgentId,
    backend: AgentBackend,
    connect: () => Promise<void>,
    startTimeoutMs = 30_000,
  ): void {
    if (this.targets.has(name)) throw new Error('Duplicate agent name');
    const target: Target = {
      id,
      principal: this.ports.principal?.(name) ?? name,
      backend,
      connect,
      ready: false,
      startTimeoutMs,
      unsubscribe: backend.subscribe((event) => this.event(target, event)),
    };
    this.targets.set(name, target);
  }
  list(): JsonValue {
    return [...this.targets].map(([name, target]) => ({
      name,
      agentId: target.id,
      capabilities: { ...target.backend.capabilities },
    }));
  }
  async start(name: string): Promise<JsonValue> {
    const target = this.target(name);
    if (target.ready && !target.backend.listAgents().includes(target.id)) this.disconnect(target);
    target.connection ??= target
      .connect()
      .then(() => {
        target.ready = true;
      })
      .catch((error: unknown) => {
        this.disconnect(target);
        throw error;
      });
    await target.connection;
    return { agentId: target.id, backendGen: target.backend.backendGen };
  }
  submit(
    name: string,
    prompt: TaskText,
    key: string,
    attachments: import('./contracts').AttachmentId[] = [],
    options?: { owner?: string; scope?: string; resumeTaskId?: TaskId; voiceCallId?: string },
  ): AgentAcceptance {
    const target = this.target(name);
    const content = resolveAgentAttachments(attachments, this.ports.attachments);
    let created = false;
    let resumeSessionId: string | undefined;
    const accepted = this.ports.store.mutate(
      options?.scope ?? `agent:${this.ports.sessionId}`,
      key,
      JSON.stringify(
        options?.resumeTaskId
          ? [name, prompt, attachments, options.resumeTaskId]
          : attachments.length
            ? [name, prompt, attachments]
            : [name, prompt],
      ),
      () => {
        if (options?.resumeTaskId)
          resumeSessionId = this.resumeReference(name, target, options.resumeTaskId, options.owner);
        created = true;
        const taskId = parseId('task', this.ports.ids.next('task'));
        const title = taskTitle(prompt, name);
        this.write(taskId, 'starting', {
          agentId: target.id,
          agent: name,
          principal: target.principal,
          ...(options?.owner ? { requester: options.owner } : {}),
          createdAt: this.ports.clock.now(),
          title,
          output: '',
          attachments,
          noticePending: false,
        });
        this.ports.store.transcript(
          this.ports.sessionId,
          agentCallTranscript(
            { id: taskId, data: { agent: name, title } },
            'agent_submit',
            prompt,
            options?.voiceCallId,
          ),
        );
        return { state: 'accepted', taskId, startState: 'starting' } as const;
      },
    );
    if (created)
      void this.run(target, name, accepted.taskId, prompt, {
        key,
        attachments: content,
        ...(resumeSessionId ? { resumeSessionId } : {}),
      });
    return accepted;
  }
  private resumeReference(name: string, target: Target, taskId: TaskId, owner?: string): string {
    const task = this.task(taskId);
    const reference = task.data['backendSessionId'];
    if (
      target.backend.capabilities.protocolRevision !== 'acp.v1' ||
      task.data.agent !== name ||
      task.data['principal'] !== target.principal ||
      task.data['requester'] !== owner ||
      (!terminal(task.state) && task.state !== 'unknown') ||
      typeof reference !== 'string' ||
      !reference.trim()
    )
      throw new InputError('ACP session cannot be continued from this task');
    return reference;
  }
  acpResult(taskId: TaskId, offset?: number, length?: number) {
    this.task(taskId);
    return this.ports.store.acpOutput.page(taskId, offset, length);
  }
  private async run(
    target: Target,
    name: string,
    taskId: TaskId,
    prompt: TaskText,
    input: {
      key: string;
      attachments: import('./contracts').AttachmentContent[];
      resumeSessionId?: string;
    },
  ): Promise<void> {
    const { key, attachments } = input;
    let submitted = false,
      expired = false;
    const expire = () => {
      expired = true;
      this.starts.delete(taskId);
      if (!this.closed && !terminal(this.task(taskId).state))
        this.startFailed(taskId, submitted ? 'unknown' : 'failed');
    };
    const stop =
      target.startTimeoutMs > 0
        ? this.ports.scheduler.after(target.startTimeoutMs, expire)
        : () => {};
    this.starts.set(taskId, stop);
    try {
      await this.start(name);
      if (this.closed || expired) return;
      if (this.task(taskId).state === 'cancel_requested') {
        this.write(taskId, 'cancelled', this.task(taskId).data);
        this.ports.attention.ready('pause');
        return;
      }
      const generation = target.backend.backendGen;
      const task = this.task(taskId);
      this.write(taskId, 'starting', { ...task.data, backendGen: generation });
      submitted = true;
      const acceptance = await target.backend.submit({
        agentId: target.id,
        taskId,
        sessionId: this.ports.sessionId,
        prompt,
        title: task.data.title,
        conversationId: task.conversationId,
        idempotencyKey: task.data['requester'] ? taskId : key,
        attachments,
        ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
      });
      if (this.closed || expired) return;
      this.confirmSubmission(target, generation, taskId, acceptance);
    } catch {
      if (!this.closed && !expired && !terminal(this.task(taskId).state))
        this.startFailed(taskId, submitted ? 'unknown' : 'failed');
    } finally {
      stop();
      this.starts.delete(taskId);
    }
  }
  private confirmSubmission(
    target: Target,
    generation: number,
    taskId: TaskId,
    acceptance: AgentAcceptance,
  ): void {
    if (generation !== target.backend.backendGen) {
      if (!terminal(this.task(taskId).state) && this.task(taskId).state !== 'unknown')
        this.startFailed(taskId, 'unknown');
      return;
    }
    this.confirm(taskId, acceptance);
  }
  private confirm(taskId: TaskId, acceptance: AgentAcceptance): void {
    const task = this.task(taskId);
    if (terminal(task.state) || task.state === 'unknown') return;
    if (acceptance.taskId !== taskId) throw new Error('Unexpected accepted task');
    if (acceptance.startState === 'queued') {
      if (task.data['taskGeneration'] === undefined && ['starting', 'queued'].includes(task.state))
        this.write(taskId, 'queued', {
          ...task.data,
          taskGeneration: acceptance.taskGeneration!,
        });
      return;
    }
    const reference = acceptance.backendSessionId;
    const confirmed = acceptance.startState === 'confirmed' && !!reference?.trim();
    if (!confirmed && acceptance.startState !== 'unconfirmed')
      throw new Error('Start confirmation missing');
    this.write(taskId, protectedState(task.state, confirmed ? 'running' : 'accepted'), {
      ...task.data,
      startState: confirmed ? 'confirmed' : 'unconfirmed',
      ...(confirmed ? { backendSessionId: reference! } : {}),
    });
  }
  private startFailed(taskId: TaskId, state: 'failed' | 'unknown'): void {
    this.write(taskId, state, {
      ...this.task(taskId).data,
      startError: this.ports.startFailure,
      noticePending: true,
    });
    this.ports.inputs.expireTask(taskId);
    this.ports.attention.ready('pause');
  }

  result(taskId: TaskId): StoredTaskResult {
    const task = this.task(taskId);
    return {
      taskId,
      state: task.state,
      agent: task.data.agent,
      title: task.data.title,
      output: asText(task.data['output']),
      ...taskMetadata(task.data),
      ...(task.state === 'queued' ? { statusNotice: this.ports.queuedNotice ?? '' } : {}),
      ...usageData(task.data),
      ...silence(task.data['silenceMs']),
      ...activityData({ activity: task.data['activity'] }),
    };
  }
  async tasks(offset = 0): Promise<AgentTaskPage> {
    const { tasks, total } = this.ports.store.taskPage(this.ports.sessionId, 10, offset);
    const page = await Promise.all(
      tasks.map(async (task): Promise<StoredTaskResult> => {
        const id = parseId('task', task.id);
        try {
          return await this.status(id);
        } catch {
          return {
            ...this.result(id),
            state: 'unknown',
            statusError: 'Task status unavailable',
            ...activityData({ activity: task.data['activity'] }, 'unknown'),
          };
        }
      }),
    );
    return {
      tasks: page as AgentTaskPage['tasks'],
      total,
      offset,
      nextOffset: offset + page.length < total ? offset + page.length : null,
    };
  }
  async requestCancel(taskId: TaskId): Promise<JsonValue> {
    return requestCancellation({
      task: await this.status(taskId),
      inputs: this.ports.inputs,
      clock: this.ports.clock,
      ids: this.ports.ids,
      presentation: this.ports.cancellation,
      cancel: () => this.cancel(taskId),
    });
  }
  async fetchResult(taskId: TaskId): Promise<StoredTaskResult> {
    const task = this.task(taskId),
      target = this.forTask(task);
    if (
      ['queued', 'starting', 'completed', 'failed', 'cancelled'].includes(task.state) ||
      unrecoverable(task, target)
    )
      return this.result(taskId);
    const result = await target.backend.result(taskId);
    return this.refresh(task, result);
  }
  statusFor(taskId: TaskId, principal: string): Promise<StoredTaskResult> {
    const task = this.task(taskId);
    if (!principal || task.data['requester'] || task.data['principal'] !== principal)
      throw new Error('Task not found');
    return this.status(taskId);
  }
  async status(taskId: TaskId): Promise<StoredTaskResult> {
    const task = this.task(taskId),
      target = this.forTask(task);
    if (
      ['queued', 'starting', 'completed', 'failed', 'cancelled'].includes(task.state) ||
      unrecoverable(task, target)
    )
      return this.result(taskId);
    if (task.state === 'cancel_requested' && task.data['backendGen'] === undefined)
      return this.result(taskId);
    const state = await target.backend.status(taskId);
    const result = await target.backend.result(taskId);
    // The later result can establish completion or loss without a backend event.
    const resultSettled = terminal(result.state) || result.state === 'unknown';
    const observed = !terminal(state) && resultSettled ? result.state : state;
    return this.refresh(task, { ...result, state: observed });
  }
  private refresh(before: Task, result: AgentResult): StoredTaskResult {
    if (this.closed) {
      const terminal = ['completed', 'failed', 'cancelled'].includes(before.state);
      return {
        taskId: before.id,
        state: terminal ? before.state : 'unknown',
        agent: before.data.agent,
        title: before.data.title,
        output: asText(before.data['output']),
        ...usageData(before.data),
        ...activityData({ activity: before.data['activity'] }, terminal ? 'historical' : 'unknown'),
      };
    }
    const current = this.task(before.id);
    // Backend reads may finish after a progress/completion/loss event. Keep the newer record.
    if (JSON.stringify(current) !== JSON.stringify(before)) return this.result(before.id);
    const state = protectedState(current.state, observedState(current, result.state));
    this.write(before.id, state, {
      ...current.data,
      output: result.output,
      ...usageFields(result),
      silenceMs: result.silenceMs ?? null,
      ...activityData(result),
    });
    if (terminal(state)) this.ports.inputs.expireTask(before.id);
    return this.result(before.id);
  }
  async cancel(taskId: TaskId): Promise<'requested'> {
    const task = this.task(taskId);
    if (['completed', 'failed', 'cancelled', 'unknown'].includes(task.state)) return 'requested';
    this.write(taskId, 'cancel_requested', task.data);
    this.ports.inputs.expireTask(taskId);
    try {
      await this.forTask(task).backend.cancel(taskId);
    } catch {
      this.write(taskId, 'unknown', { ...task.data, noticePending: true });
      this.ports.attention.ready('pause');
    }
    return 'requested';
  }
  canSteer(result: Pick<AgentResult, 'taskId' | 'state'>): boolean {
    return this.steerRestriction(this.task(result.taskId), result.state) === undefined;
  }
  private steerRestriction(task: Task, observed: Task['state']): string | undefined {
    if (observed === 'unknown' || task.state === 'unknown') return 'Task status is unknown';
    const active = ['running', 'waiting_input'];
    if (!active.includes(observed) || !active.includes(task.state)) return 'Task is not running';
    const target = this.targets.get(task.data.agent);
    if (!target?.backend.capabilities.steer) return 'Steering unavailable for this agent';
    if (
      this.closed ||
      task.data['agentId'] !== target.id ||
      task.data['backendGen'] !== target.backend.backendGen
    )
      return 'Steering unavailable for this task connection';
  }
  async steer(taskId: TaskId, prompt: TaskText, voiceCallId?: string): Promise<void> {
    const before = this.task(taskId);
    const blocked = this.steerRestriction(before, before.state);
    if (blocked) throw new Error(blocked);
    const observed = await this.status(taskId).catch(() => {
      throw new Error('Task status is unknown');
    });
    const task = this.task(taskId);
    const restriction = this.steerRestriction(task, observed.state);
    if (restriction) throw new Error(restriction);
    const target = this.forTask(task);
    await target.backend.steer(taskId, prompt);
    this.ports.store.transcript(
      task.sessionId,
      agentCallTranscript(task, 'agent_steer', prompt, voiceCallId),
    );
  }
  private event(target: Target, value: AgentEvent): void {
    const event = parseAgentEvent(value);
    if (!this.currentGeneration(target, event)) return;
    const task = this.task(event.taskId),
      prior = task.data;
    if (
      prior['agentId'] !== target.id ||
      prior['backendGen'] !== event.backendGen ||
      terminal(task.state) ||
      (prior['taskGeneration'] !== undefined && prior['taskGeneration'] !== event.taskGeneration)
    )
      return;
    this.observeConnection(target, event);
    if (task.state === 'cancel_requested' && event.type === 'request') {
      this.cancelLateRequest(target, event);
      return;
    }
    this.recordEvent(task, event);
    if (event.silenceMs !== undefined || event.type === 'queued')
      this.ports.attention.ready('pause');
    if (event.type === 'request' && event.request) {
      this.request(target, event, event.request, prior.agent);
    } else if (['lost', 'completed', 'failed'].includes(event.type)) {
      this.ports.inputs.expireTask(event.taskId);
      this.ports.attention.ready('pause');
    }
  }
  private observeConnection(target: Target, event: AgentEvent): void {
    if (event.type === 'lost' && !target.backend.listAgents().includes(target.id))
      this.disconnect(target);
  }
  private recordEvent(task: Task, event: AgentEvent): void {
    const prior = task.data;
    const observed = event.backendSessionId
      ? eventState(event)
      : observedState(task, eventState(event));
    // Completed/cancelled is taken from the backend's observed result, never from cancel_requested.
    this.write(event.taskId, protectedState(task.state, observed), {
      ...prior,
      output: event.output ?? prior['output'] ?? '',
      ...(event.taskGeneration === undefined ? {} : { taskGeneration: event.taskGeneration }),
      ...(event.rejectionCode ? { rejectionCode: event.rejectionCode } : {}),
      ...(event.backendSessionId
        ? { backendSessionId: event.backendSessionId, startState: 'confirmed' }
        : {}),
      ...usageFields(event),
      ...activityData(event),
      ...(startLoss(task, event) ? { startError: this.ports.startFailure } : {}),
      ...this.notice(event, prior.agent),
    });
  }
  private notice(event: AgentEvent, source: string) {
    return {
      silenceMs: event.silenceMs ?? null,
      silenceNotice:
        event.silenceMs === undefined
          ? ''
          : (this.ports.silenceNotice ?? '')
              .replaceAll('{agent}', source)
              .replaceAll('{minutes}', String(event.silenceMs / 60_000)),
      queuedNotice: event.type === 'queued' ? (this.ports.queuedNotice ?? '') : '',
      noticePending:
        event.type === 'queued' ||
        event.silenceMs !== undefined ||
        !['progress', 'request', 'starting', 'queued'].includes(event.type),
    };
  }
  private currentGeneration(target: Target, event: AgentEvent): boolean {
    return (
      !this.closed && event.agentId === target.id && event.backendGen === target.backend.backendGen
    );
  }
  private request(target: Target, event: AgentEvent, input: PendingInput, source: string): void {
    this.ports.inputs.addAgent({ ...input, source }, async (answer) => {
      if (
        event.backendGen !== target.backend.backendGen ||
        (event.taskGeneration !== undefined &&
          this.task(event.taskId).data['taskGeneration'] !== event.taskGeneration)
      )
        throw new Conflict('Stale backend generation');
      await target.backend.answerRequest(answer);
      const current = this.task(event.taskId);
      if (
        current.state === 'waiting_input' &&
        !this.ports.inputs.list().some((pending) => pending.taskId === event.taskId)
      )
        this.write(
          event.taskId,
          current.data['backendSessionId'] ? 'running' : 'accepted',
          current.data,
        );
    });
  }
  private cancelLateRequest(target: Target, event: AgentEvent): void {
    if (!event.request) return;
    void target.backend
      .answerRequest({ requestId: event.request.requestId, outcome: 'timeout' })
      .catch(() => {
        if (!this.closed)
          this.ports.store.recordEvent(this.ports.sessionId, 'request.cancel_unknown', {
            requestId: event.request!.requestId,
          });
      });
  }
  private disconnect(target: Target): void {
    delete target.connection;
    target.ready = false;
  }
  private target(name: string): Target {
    const target = this.targets.get(name);
    if (!target)
      throw new Error(
        `Unknown agent: ${name}. Configured agents: ${[...this.targets.keys()].join(', ') || '(none)'}`,
      );
    return target;
  }
  private task(id: TaskId): Task {
    const task = this.ports.store.record(id);
    if (!task || !('conversationId' in task) || task.sessionId !== this.ports.sessionId)
      throw new Error('Unknown task');
    return task;
  }
  private forTask(task: Task): Target {
    return this.target(task.data.agent);
  }
  private write(id: TaskId, state: Task['state'], details: Task['data']): void {
    const now = this.ports.clock.now();
    this.ports.store.putRecord({
      id,
      sessionId: this.ports.sessionId,
      conversationId: conversationId(this.ports.sessionId),
      state,
      data: {
        ...details,
        updatedAt: now,
        ...activityData({ activity: details['activity'] }, freshness(state)),
        ...(terminal(state) ? { finishedAt: details.finishedAt ?? now } : {}),
      },
    });
  }
  close(): void {
    this.starts.forEach((stop) => stop());
    this.starts.clear();
    for (const target of this.targets.values()) {
      this.disconnect(target);
      target.backend.close();
      target.unsubscribe();
    }
    this.closed = true;
  }
}
function unrecoverable(task: Task, target: Target): boolean {
  return task.state === 'unknown' && target.backend.capabilities.recovery === 'lost';
}
