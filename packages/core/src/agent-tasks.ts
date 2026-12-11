import { conversationId, taskTitle } from './backend-contracts';
import { askMessageForRequest } from './messages';
import { parseId } from './contracts';
import type {
  AgentAcceptance,
  AgentBackend,
  AgentEvent,
  AgentId,
  AgentResult,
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
} from './contracts';
import type { Store } from './store';
import type { PendingInputs } from './pending-input';
import { parseAgentEvent } from './validation';

type Target = {
  id: AgentId;
  backend: AgentBackend;
  connect: () => Promise<void>;
  connection?: Promise<void>;
  ready: boolean;
  unsubscribe: () => void;
};
export class AgentTasks {
  private readonly targets = new Map<string, Target>();
  private closed = false;
  constructor(
    private readonly ports: {
      store: Store;
      sessionId: SessionId;
      clock: Clock;
      ids: Identity;
      inputs: PendingInputs;
      attention: AttentionSignal;
    },
  ) {
    for (const record of ports.store.records(ports.sessionId)) {
      if (
        record.id.startsWith('task_') &&
        ['accepted', 'running', 'waiting_input', 'cancel_requested'].includes(record.state)
      )
        ports.store.putRecord({
          ...record,
          state: 'unknown',
          data: { ...data(record.data), noticePending: true },
        } as Task);
      if (
        record.id.startsWith('req_') &&
        record.state === 'open' &&
        !askMessageForRequest(ports.store, record)
      )
        ports.store.putRecord({ ...record, state: 'expired' } as Request);
    }
  }
  register(name: string, id: AgentId, backend: AgentBackend, connect: () => Promise<void>): void {
    if (this.targets.has(name)) throw new Error('Duplicate agent name');
    const target: Target = {
      id,
      backend,
      connect,
      ready: false,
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
  submit(name: string, prompt: TaskText, key: string): AgentAcceptance {
    const target = this.target(name);
    let created = false;
    const accepted = this.ports.store.mutate(
      `agent:${this.ports.sessionId}`,
      key,
      JSON.stringify([name, prompt]),
      () => {
        created = true;
        const taskId = parseId('task', this.ports.ids.next('task'));
        this.write(taskId, 'accepted', {
          agentId: target.id,
          agent: name,
          title: taskTitle(undefined, name),
          conversationId: conversationId(this.ports.sessionId),
          output: '',
          noticePending: false,
        });
        return { state: 'accepted', taskId } as const;
      },
    );
    if (created) void this.run(target, name, accepted.taskId, prompt, key);
    return accepted;
  }
  private async run(
    target: Target,
    name: string,
    taskId: TaskId,
    prompt: TaskText,
    key: string,
  ): Promise<void> {
    try {
      await this.start(name);
      if (this.closed) return;
      if (this.task(taskId).state === 'cancel_requested') {
        this.write(taskId, 'cancelled', data(this.task(taskId).data));
        this.ports.attention.ready('pause');
        return;
      }
      this.write(taskId, 'running', {
        ...data(this.task(taskId).data),
        backendGen: target.backend.backendGen,
      });
      await target.backend.submit({
        agentId: target.id,
        taskId,
        sessionId: this.ports.sessionId,
        prompt,
        title: taskTitle(undefined, name),
        conversationId: conversationId(this.ports.sessionId),
        idempotencyKey: key,
      });
    } catch {
      if (!this.closed) {
        this.write(taskId, 'failed', { ...data(this.task(taskId).data), noticePending: true });
        this.ports.attention.ready('pause');
      }
    }
  }
  result(taskId: TaskId): AgentResult {
    const task = this.task(taskId);
    return { taskId, state: task.state, output: asText(data(task.data)['output']) };
  }
  async fetchResult(taskId: TaskId): Promise<AgentResult> {
    const task = this.task(taskId),
      target = this.forTask(task);
    if (['accepted', 'failed', 'cancelled'].includes(task.state)) return this.result(taskId);
    const result = await target.backend.result(taskId);
    return this.refresh(task, result);
  }
  async status(taskId: TaskId): Promise<AgentResult> {
    const task = this.task(taskId),
      target = this.forTask(task);
    if (['accepted', 'completed', 'failed', 'cancelled'].includes(task.state))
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
      };
    }
    const current = this.task(before.id);
    // Backend reads may finish after a progress/completion/loss event. Keep the newer record.
    if (JSON.stringify(current) !== JSON.stringify(before)) return this.result(before.id);
    const state = protectedState(current.state, result.state);
    this.write(before.id, state, { ...data(current.data), output: result.output });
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
    const target = this.forTask(this.task(taskId));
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
      terminal(task.state)
    )
      return;
    if (event.type === 'lost') this.disconnect(target);
    if (task.state === 'cancel_requested' && event.type === 'request') {
      this.cancelLateRequest(target, event);
      return;
    }
    const state = protectedState(task.state, eventState(event));
    // Completed/cancelled is taken from the backend's observed result, never from cancel_requested.
    const finalState = state;
    this.write(event.taskId, finalState, {
      ...prior,
      output: event.output ?? prior['output'] ?? '',
      noticePending: event.type !== 'progress' && event.type !== 'request',
    });
    if (event.type === 'request' && event.request) {
      this.request(target, event, event.request, asText(prior['agent']));
    } else if (event.type !== 'progress') {
      this.ports.inputs.expireTask(event.taskId);
      this.ports.attention.ready('pause');
    }
  }
  private currentGeneration(target: Target, event: AgentEvent): boolean {
    return (
      !this.closed && event.agentId === target.id && event.backendGen === target.backend.backendGen
    );
  }
  private request(target: Target, event: AgentEvent, input: PendingInput, source: string): void {
    this.ports.inputs.add({ ...input, source }, async (answer) => {
      if (event.backendGen !== target.backend.backendGen)
        throw new Error('Stale backend generation');
      await target.backend.answerRequest(answer);
      const current = this.task(event.taskId);
      if (
        current.state === 'waiting_input' &&
        !this.ports.inputs.list().some((pending) => pending.taskId === event.taskId)
      )
        this.write(event.taskId, 'running', data(current.data));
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
    if (!target) throw new Error('Unknown agent');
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
    this.ports.store.putRecord({ id, sessionId: this.ports.sessionId, state, data: value });
  }
  close(): void {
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
  if (current === 'waiting_input' && observed === 'running') return current;
  return observed;
}
