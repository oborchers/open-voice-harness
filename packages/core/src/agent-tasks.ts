import {
  closedTaskResult,
  eventState,
  freshness,
  observedState,
  protectedState,
  storedTaskResult,
  startLoss,
  taskNotice,
  terminal,
  usageFields,
  usesStoredResult,
} from './agent-task-metadata';
import { requestCancellation } from './agent-cancellation';
import { forwardFollowUp, steeringBackend } from './agent-follow-up';
import type { CancellationPresentation } from './agent-cancellation';
import { conversationId, prepareAgentSubmission, taskTitle } from './backend-contracts';
import { askMessageForRequest } from './messages';
import {
  requestFingerprint,
  resumeAgentTask,
  acceptedFolder,
  folderFromTask,
  previewFolder,
  type TaskSubmissionOptions,
  type AgentTargetOptions,
} from './agent-task-folder';
import { parseId } from './contracts';
import type {
  AgentAcceptance,
  AgentBackend,
  AgentEvent,
  AgentId,
  AgentResult,
  AgentTaskPage,
  AgentWorkingFolder,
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
import { inspectTarget, type Target } from './agent-target';
import type { PendingInputs } from './pending-input';
import { parseAgentEvent } from './validation';
import { activityData } from './agent-presentation';
import { resolveAgentAttachments } from './agent-attachments';
import { agentCallTranscript } from './tool-transcript';

type StoredTaskResult = AgentResult & Pick<Task['data'], 'agent' | 'title'>;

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
      preferredAgent?: (() => string | null) | undefined;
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
    options?: AgentTargetOptions,
  ): void {
    if (this.targets.has(name)) throw new Error('Duplicate agent name');
    const target: Target = {
      id,
      principal: this.ports.principal?.(name) ?? name,
      backend,
      connect,
      ready: false,
      startTimeoutMs: options?.startTimeoutMs ?? 30_000,
      executionRoute: options?.executionRoute ?? 'unknown',
      model: options?.model,
      ...(options?.check ? { check: options.check } : {}),
      ...(options?.workingFolders ? { workingFolders: options.workingFolders } : {}),
      unsubscribe: backend.subscribe((event) => this.event(target, event)),
    };
    this.targets.set(name, target);
  }
  list(): JsonValue {
    const preferred = this.preferredAgent();
    return [...this.targets].map(([name, target]) => ({
      name,
      agentId: target.id,
      kind: 'local_agent',
      executionRoute: target.executionRoute,
      capabilities: { ...target.backend.capabilities },
      ...(target.workingFolders ? { supportsWorkingFolder: true } : {}),
      ...(name === preferred ? { preferred: true } : {}),
    }));
  }
  preferredAgent(): string | null {
    return this.ports.preferredAgent?.() ?? null;
  }
  inspect(name: string) {
    const target = this.targets.get(name);
    return target && inspectTarget(target);
  }
  hasWorkingFolders(): boolean {
    return [...this.targets.values()].some((target) => target.workingFolders !== undefined);
  }
  executionChoices() {
    return [...this.targets].map(([name, { executionRoute }]) => ({ name, executionRoute }));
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
    options?: TaskSubmissionOptions,
  ): AgentAcceptance {
    const target = this.target(name);
    let launch: Parameters<AgentTasks['run']>[4] | undefined;
    const accepted = this.ports.store.mutate(
      options?.scope ?? `agent:${this.ports.sessionId}`,
      key,
      requestFingerprint(name, prompt, attachments, options),
      () => {
        const resume = this.resumeReference(name, target, options);
        const location = acceptedFolder(
          target.workingFolders,
          options?.workingFolder,
          resume?.folder,
        );
        launch = {
          key,
          attachments: resolveAgentAttachments(attachments, this.ports.attachments),
          ...(resume ? { resumeSessionId: resume.reference } : {}),
        };
        const taskId = parseId('task', this.ports.ids.next('task'));
        const title = taskTitle(prompt, name);
        const { executionRoute } = target;
        this.write(taskId, 'starting', {
          agentId: target.id,
          agent: name,
          executionRoute,
          principal: target.principal,
          ...(options?.owner ? { requester: options.owner } : {}),
          createdAt: this.ports.clock.now(),
          title,
          output: '',
          attachments,
          noticePending: false,
          ...location,
        });
        this.ports.store.usage.acceptAgent(taskId, this.ports.sessionId, {
          ...target,
          ...location,
        });
        this.ports.store.transcript(
          this.ports.sessionId,
          agentCallTranscript(
            { id: taskId, data: { agent: name, title, executionRoute, ...location } },
            'agent_submit',
            prompt,
            options?.voiceCallId,
          ),
        );
        return {
          state: 'accepted',
          taskId,
          startState: 'starting',
          executionRoute,
          ...(location.workingFolder ? { workingFolder: location.workingFolder } : {}),
        } as const;
      },
    );
    if (launch) void this.run(target, name, accepted.taskId, prompt, launch);
    return { ...accepted, executionRoute: accepted.executionRoute ?? 'unknown' };
  }
  previewWorkingFolder(
    name: string,
    options: Pick<TaskSubmissionOptions, 'workingFolder' | 'resumeTaskId'>,
  ): AgentWorkingFolder {
    const target = this.target(name);
    const resume = this.resumeReference(name, target, options);
    return previewFolder(target.workingFolders, options.workingFolder, resume?.folder);
  }
  private resumeReference(name: string, target: Target, options?: TaskSubmissionOptions) {
    if (!options?.resumeTaskId) return;
    return resumeAgentTask(this.task(options.resumeTaskId), { name, target, owner: options.owner });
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
    return storedTaskResult(this.task(taskId), this.ports.queuedNotice);
  }

  async tasks(offset = 0, forModel = false): Promise<AgentTaskPage> {
    const { tasks, total } = this.ports.store.taskPage(this.ports.sessionId, 10, offset);
    const page = await Promise.all(
      tasks.map(async (task): Promise<StoredTaskResult> => {
        const id = parseId('task', task.id);
        try {
          return await this.status(id, forModel);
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
  async fetchResult(taskId: TaskId, forModel = false): Promise<StoredTaskResult> {
    const task = this.task(taskId);
    const target = this.observationTarget(task);
    const result = target
      ? this.refresh(task, await target.backend.result(taskId))
      : this.result(taskId);
    return this.modelResult(result, forModel);
  }
  private modelResult(result: StoredTaskResult, forModel: boolean): StoredTaskResult {
    const { store, sessionId } = this.ports;
    if (forModel && !this.closed && (terminal(result.state) || result.state === 'unknown')) {
      const entry = store.conversations.inbox.outcomeRevision(sessionId, result.taskId);
      if (entry) store.markInboxRead(sessionId, [entry]);
    }
    return result;
  }
  statusFor(taskId: TaskId, principal: string): Promise<StoredTaskResult> {
    const task = this.task(taskId);
    if (!principal || task.data['requester'] || task.data['principal'] !== principal)
      throw new Error('Task not found');
    return this.status(taskId);
  }
  async status(taskId: TaskId, forModel = false): Promise<StoredTaskResult> {
    const task = this.task(taskId);
    const target = this.observationTarget(task);
    if (!target) return this.modelResult(this.result(taskId), forModel);
    if (task.state === 'cancel_requested' && task.data['backendGen'] === undefined)
      return this.result(taskId);
    const state = await target.backend.status(taskId);
    const result = await target.backend.result(taskId);
    // The later result can establish completion or loss without a backend event.
    const resultSettled = terminal(result.state) || result.state === 'unknown';
    const observed = !terminal(state) && resultSettled ? result.state : state;
    return this.modelResult(this.refresh(task, { ...result, state: observed }), forModel);
  }
  private refresh(before: Task, result: AgentResult): StoredTaskResult {
    if (this.closed) return closedTaskResult(before);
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
    const task = this.task(result.taskId);
    return (
      !this.closed &&
      typeof steeringBackend(task, result.state, this.targets.get(task.data.agent)) !== 'string'
    );
  }
  steer(taskId: TaskId, prompt: TaskText, voiceCallId?: string): Promise<void> {
    return forwardFollowUp(
      {
        task: (id) => this.task(id),
        status: (id) => this.status(id),
        target: (task) => (this.closed ? undefined : this.targets.get(task.data.agent)),
        store: this.ports.store,
      },
      taskId,
      prompt,
      voiceCallId,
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
  private observationTarget(task: Task): Target | undefined {
    if (terminal(task.state)) return;
    const target = this.forTask(task);
    if (!usesStoredResult(task.state, target.backend.capabilities.recovery)) return target;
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
