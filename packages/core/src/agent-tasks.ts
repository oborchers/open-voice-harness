import { requestCancellation } from './agent-cancellation';
import type { CancellationPresentation } from './agent-cancellation';
import { conversationId, taskTitle } from './backend-contracts';
import { askMessageForRequest } from './messages';
import { parseId } from './contracts';
import type {
  AgentAcceptance,
  AgentBackend,
  AgentEvent,
  AgentId,
  AgentResult,
  BuiltinUsage,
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
  Request,
  Scheduler,
} from './contracts';
import { Conflict, type Store } from './store';
import type { PendingInputs } from './pending-input';
import { parseAgentEvent } from './validation';
import { activityData } from './agent-presentation';
import { resolveAgentAttachments } from './agent-attachments';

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
    for (const record of ports.store.records(ports.sessionId)) {
      if (
        record.id.startsWith('task_') &&
        ['queued', 'accepted', 'starting', 'running', 'waiting_input', 'cancel_requested'].includes(
          record.state,
        )
      )
        ports.store.putRecord({
          ...record,
          state: 'unknown',
          data: {
            ...data(record.data),
            ...activityData(data(record.data), 'unknown'),
            noticePending: true,
          },
        } as Task);
      if (
        record.id.startsWith('req_') &&
        record.state === 'open' &&
        !askMessageForRequest(ports.store, record)
      )
        ports.store.putRecord({ ...record, state: 'expired' } as Request);
    }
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
  ): AgentAcceptance {
    const target = this.target(name);
    const content = resolveAgentAttachments(attachments, this.ports.attachments);
    let created = false;
    const accepted = this.ports.store.mutate(
      `agent:${this.ports.sessionId}`,
      key,
      JSON.stringify(attachments.length ? [name, prompt, attachments] : [name, prompt]),
      () => {
        created = true;
        const taskId = parseId('task', this.ports.ids.next('task'));
        this.write(taskId, 'starting', {
          agentId: target.id,
          agent: name,
          principal: target.principal,
          title: taskTitle(prompt, name),
          conversationId: conversationId(this.ports.sessionId),
          output: '',
          attachments,
          noticePending: false,
        });
        return { state: 'accepted', taskId, startState: 'starting' } as const;
      },
    );
    if (created)
      void this.run(target, name, accepted.taskId, prompt, { key, attachments: content });
    return accepted;
  }
  private async run(
    target: Target,
    name: string,
    taskId: TaskId,
    prompt: TaskText,
    input: { key: string; attachments: import('./contracts').AttachmentContent[] },
  ): Promise<void> {
    const { key, attachments } = input;
    let submitted = false,
      expired = false;
    const stop = this.ports.scheduler.after(target.startTimeoutMs, () => {
      expired = true;
      this.starts.delete(taskId);
      if (!this.closed && !terminal(this.task(taskId).state))
        this.startFailed(taskId, submitted ? 'unknown' : 'failed');
    });
    this.starts.set(taskId, stop);
    try {
      await this.start(name);
      if (this.closed || expired) return;
      if (this.task(taskId).state === 'cancel_requested') {
        this.write(taskId, 'cancelled', data(this.task(taskId).data));
        this.ports.attention.ready('pause');
        return;
      }
      const generation = target.backend.backendGen;
      this.write(taskId, 'starting', { ...data(this.task(taskId).data), backendGen: generation });
      submitted = true;
      const acceptance = await target.backend.submit({
        agentId: target.id,
        taskId,
        sessionId: this.ports.sessionId,
        prompt,
        title: asText(data(this.task(taskId).data)['title']),
        conversationId: conversationId(this.ports.sessionId),
        idempotencyKey: key,
        attachments,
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
      if (
        data(task.data)['taskGeneration'] === undefined &&
        ['starting', 'queued'].includes(task.state)
      )
        this.write(taskId, 'queued', {
          ...data(task.data),
          taskGeneration: acceptance.taskGeneration!,
        });
      return;
    }
    const reference = acceptance.backendSessionId;
    const confirmed = acceptance.startState === 'confirmed' && !!reference?.trim();
    if (!confirmed && acceptance.startState !== 'unconfirmed')
      throw new Error('Start confirmation missing');
    this.write(taskId, protectedState(task.state, confirmed ? 'running' : 'accepted'), {
      ...data(task.data),
      startState: confirmed ? 'confirmed' : 'unconfirmed',
      ...(confirmed ? { backendSessionId: reference! } : {}),
    });
  }
  private startFailed(taskId: TaskId, state: 'failed' | 'unknown'): void {
    this.write(taskId, state, {
      ...data(this.task(taskId).data),
      startError: this.ports.startFailure,
      noticePending: true,
    });
    this.ports.inputs.expireTask(taskId);
    this.ports.attention.ready('pause');
  }

  result(taskId: TaskId): AgentResult {
    const task = this.task(taskId);
    return {
      taskId,
      state: task.state,
      agent: asText(data(task.data)['agent']),
      title: asText(data(task.data)['title']),
      output: asText(data(task.data)['output']),
      ...taskMetadata(data(task.data)),
      ...(task.state === 'queued' ? { statusNotice: this.ports.queuedNotice ?? '' } : {}),
      ...usageData(task.data),
      ...silence(data(task.data)['silenceMs']),
      ...activityData(data(task.data)),
    };
  }
  async tasks(offset = 0): Promise<AgentTaskPage> {
    const tasks = this.ports.store
      .records(this.ports.sessionId)
      .filter((task) => task.id.startsWith('task_'))
      .sort((a, b) => {
        const done = (state: string) => ['completed', 'failed', 'cancelled'].includes(state);
        return (
          Number(done(a.state)) - Number(done(b.state)) ||
          asText(data(b.data)['finishedAt']).localeCompare(asText(data(a.data)['finishedAt'])) ||
          b.id.localeCompare(a.id)
        );
      });
    const page = await Promise.all(
      tasks.slice(offset, offset + 10).map(async (task): Promise<AgentResult> => {
        const id = parseId('task', task.id);
        try {
          return await this.status(id);
        } catch {
          return {
            ...this.result(id),
            state: 'unknown',
            statusError: 'Task status unavailable',
            ...activityData(data(task.data), 'unknown'),
          };
        }
      }),
    );
    return {
      tasks: page as AgentTaskPage['tasks'],
      total: tasks.length,
      offset,
      nextOffset: offset + page.length < tasks.length ? offset + page.length : null,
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
  async fetchResult(taskId: TaskId): Promise<AgentResult> {
    const task = this.task(taskId),
      target = this.forTask(task);
    if (
      ['queued', 'starting', 'failed', 'cancelled'].includes(task.state) ||
      unrecoverable(task, target)
    )
      return this.result(taskId);
    const result = await target.backend.result(taskId);
    return this.refresh(task, result);
  }
  statusFor(taskId: TaskId, principal: string): Promise<AgentResult> {
    const task = this.task(taskId);
    if (!principal || data(task.data)['principal'] !== principal) throw new Error('Task not found');
    return this.status(taskId);
  }
  async status(taskId: TaskId): Promise<AgentResult> {
    const task = this.task(taskId),
      target = this.forTask(task);
    if (
      ['queued', 'starting', 'completed', 'failed', 'cancelled'].includes(task.state) ||
      unrecoverable(task, target)
    )
      return this.result(taskId);
    const state = await target.backend.status(taskId);
    const result = await target.backend.result(taskId);
    return this.refresh(task, { ...result, state });
  }
  private refresh(before: Task, result: AgentResult): AgentResult {
    if (this.closed) {
      const terminal = ['completed', 'failed', 'cancelled'].includes(before.state);
      return {
        taskId: before.id,
        state: terminal ? before.state : 'unknown',
        output: asText(data(before.data)['output']),
        ...usageData(before.data),
        ...activityData(data(before.data), terminal ? 'historical' : 'unknown'),
      };
    }
    const current = this.task(before.id);
    // Backend reads may finish after a progress/completion/loss event. Keep the newer record.
    if (JSON.stringify(current) !== JSON.stringify(before)) return this.result(before.id);
    const state = protectedState(current.state, observedState(current, result.state));
    this.write(before.id, state, {
      ...data(current.data),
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
    this.write(taskId, 'cancel_requested', data(task.data));
    this.ports.inputs.expireTask(taskId);
    try {
      await this.forTask(task).backend.cancel(taskId);
    } catch {
      this.write(taskId, 'unknown', { ...data(task.data), noticePending: true });
      this.ports.attention.ready('pause');
    }
    return 'requested';
  }
  async steer(taskId: TaskId, prompt: TaskText): Promise<void> {
    const task = this.task(taskId);
    if (!['running', 'waiting_input'].includes(task.state)) throw new Error('Task is not running');
    const target = this.forTask(task);
    if (!target.backend.capabilities.steer) throw new Error('Steering unavailable');
    await target.backend.steer(taskId, prompt);
  }
  private event(target: Target, value: AgentEvent): void {
    const event = parseAgentEvent(value);
    if (!this.currentGeneration(target, event)) return;
    const task = this.task(event.taskId),
      prior = data(task.data);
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
      this.request(target, event, event.request, asText(prior['agent']));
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
    const prior = data(task.data);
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
      ...this.notice(event, asText(prior['agent'])),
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
          data(this.task(event.taskId).data)['taskGeneration'] !== event.taskGeneration)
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
          data(current.data)['backendSessionId'] ? 'running' : 'accepted',
          data(current.data),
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
    if (!task || !task.id.startsWith('task_') || task.sessionId !== this.ports.sessionId)
      throw new Error('Unknown task');
    return task as Task;
  }
  private forTask(task: Task): Target {
    return this.target(asText(data(task.data)['agent']));
  }
  private write(id: TaskId, state: Task['state'], value: JsonValue): void {
    const details = data(value);
    this.ports.store.putRecord({
      id,
      sessionId: this.ports.sessionId,
      state,
      data: {
        ...details,
        ...activityData(details, freshness(state)),
        ...(terminal(state) ? { finishedAt: details['finishedAt'] ?? this.ports.clock.now() } : {}),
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
function data(value: JsonValue): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asText(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : '';
}
function eventState(event: AgentEvent): Task['state'] {
  const states = {
    queued: 'queued',
    starting: 'starting',
    lost: 'unknown',
    request: 'waiting_input',
    progress: 'running',
    failed: 'failed',
    completed: event.state ?? 'completed',
  } as const;
  return states[event.type];
}

function terminal(state: Task['state']): boolean {
  return ['completed', 'failed', 'cancelled'].includes(state);
}
function protectedState(current: Task['state'], observed: Task['state']): Task['state'] {
  if (terminal(observed) || observed === 'unknown') return observed;
  if (current === 'cancel_requested') return current;
  if (
    current === 'waiting_input' &&
    ['queued', 'accepted', 'starting', 'running'].includes(observed)
  )
    return current;
  return observed;
}

function freshness(state: Task['state']): import('./contracts').AgentActivity['freshness'] {
  return state === 'unknown' ? 'unknown' : terminal(state) ? 'historical' : 'current';
}
function observedState(task: Task, observed: Task['state']): Task['state'] {
  if (observed !== 'running' || data(task.data)['backendSessionId']) return observed;
  return task.state === 'running' ? 'accepted' : task.state;
}

function startLoss(task: Task, event: AgentEvent): boolean {
  return ['lost', 'failed'].includes(event.type) && task.state === 'starting';
}

function silence(value: JsonValue | undefined): { silenceMs?: number } {
  return typeof value === 'number' ? { silenceMs: value } : {};
}

function taskMetadata(value: { [key: string]: JsonValue }) {
  return {
    ...(typeof value['taskGeneration'] === 'number'
      ? { taskGeneration: value['taskGeneration'] }
      : {}),
    ...(value['rejectionCode'] === 'queue_capacity'
      ? { rejectionCode: 'queue_capacity' as const }
      : {}),
  };
}

function usageData(value: JsonValue): { usage?: BuiltinUsage } {
  const usage = data(value)['usage'];
  return usage ? { usage: structuredClone(usage) as unknown as BuiltinUsage } : {};
}

function usageFields(value: { usage?: BuiltinUsage }): { usage?: { [key: string]: JsonValue } } {
  return value.usage ? { usage: { ...value.usage } } : {};
}

function unrecoverable(task: Task, target: Target): boolean {
  return task.state === 'unknown' && target.backend.capabilities.recovery === 'lost';
}
