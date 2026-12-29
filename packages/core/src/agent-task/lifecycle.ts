import { conversationId, prepareAgentSubmission } from '../backend-contracts';
import type {
  AgentAcceptance,
  AgentEvent,
  JsonValue,
  PendingInput,
  Task,
  TaskId,
  TaskText,
  TranscriptAttachment,
} from '../contracts';
import { Conflict } from '../kernel-errors';
import { parseAgentEvent } from '../validation';
import { folderFromTask } from './folder';
import { choiceFields } from './model-choice';
import {
  eventState,
  freshness,
  interimMarks,
  observedState,
  protectedState,
  startLoss,
  taskNotice,
  terminal,
  usesStoredResult,
  usageFields,
} from './metadata';
import type { AgentTaskPorts, TaskLaunch } from './ports';
import { activityData } from './presentation';
import type { Target } from './target';

export abstract class TaskLifecycle {
  protected readonly targets = new Map<string, Target>();
  protected closed = false;
  protected readonly starts = new Map<TaskId, () => void>();
  constructor(protected readonly ports: AgentTaskPorts) {}
  abstract start(name: string): Promise<JsonValue>;
  protected async run(
    target: Target,
    name: string,
    taskId: TaskId,
    prompt: TaskText,
    input: TaskLaunch,
  ): Promise<void> {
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
      const submit = prepareAgentSubmission(target.backend);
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
      const acceptance = await submit({
        agentId: target.id,
        taskId,
        sessionId: this.ports.sessionId,
        prompt,
        title: task.data.title,
        conversationId: task.conversationId,
        idempotencyKey: task.data['requester'] ? taskId : input.key,
        attachments: input.attachments,
        ...folderFromTask(task.data),
        ...(task.data.choice ? { choice: task.data.choice } : {}),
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

  protected event(target: Target, value: AgentEvent): void {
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
      ...(event.rejectionMessage ? { rejectionMessage: event.rejectionMessage } : {}),
      ...(event.backendSessionId
        ? { backendSessionId: event.backendSessionId, startState: 'confirmed' }
        : {}),
      ...usageFields(event),
      ...choiceFields(event),
      ...activityData(event),
      ...interimMarks(task, event),
      ...(startLoss(task, event)
        ? { startError: event.rejectionMessage ?? this.ports.startFailure }
        : {}),
      ...taskNotice(event, prior.agent, this.ports),
    });
  }
  private currentGeneration(target: Target, event: AgentEvent): boolean {
    return (
      !this.closed && event.agentId === target.id && event.backendGen === target.backend.backendGen
    );
  }
  private request(target: Target, event: AgentEvent, input: PendingInput, source: string): void {
    const workingFolder =
      input.kind === 'permission' ? this.task(event.taskId).data.workingFolder : undefined;
    const request = { ...input, source, ...(workingFolder ? { workingFolder } : {}) };
    // Only the authenticated back channel can set this independent reply reference.
    delete request.relatedTaskId;
    this.ports.inputs.addAgent(request, async (answer) => {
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
  protected disconnect(target: Target): void {
    delete target.connection;
    target.ready = false;
  }
  protected target(name: string): Target {
    const target = this.targets.get(name);
    if (!target)
      throw new Error(
        `Unknown agent: ${name}. Configured agents: ${[...this.targets.keys()].join(', ') || '(none)'}`,
      );
    return target;
  }
  protected task(id: TaskId): Task {
    const task = this.ports.store.record(id);
    if (!task || !('conversationId' in task) || task.sessionId !== this.ports.sessionId)
      throw new Error('Unknown task');
    return task;
  }
  protected observationTarget(task: Task): Target | undefined {
    // Nothing runs a mailbox task, so its stored state is all there is, also without its agent.
    if (terminal(task.state) || task.data.mailbox) return;
    const target = this.target(task.data.agent);
    if (!usesStoredResult(task.state, target.backend.capabilities.recovery)) return target;
  }
  /** Images the agent returned so far. They appear with its result. */
  addResultAttachments(id: TaskId, attachments: TranscriptAttachment[]): void {
    const task = this.task(id);
    const added = attachments as unknown as JsonValue[];
    const resultAttachments = [...(task.data.resultAttachments ?? []), ...added];
    this.ports.store.putRecord({ ...task, data: { ...task.data, resultAttachments } });
  }
  protected write(id: TaskId, state: Task['state'], details: Task['data']): void {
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
}
