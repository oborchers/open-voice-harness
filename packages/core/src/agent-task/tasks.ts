import { taskTitle } from '../backend-contracts';
import { normalizeTopic, parseId } from '../contracts';
import type {
  AgentAcceptance,
  AgentBackend,
  AgentId,
  AgentResult,
  AgentTaskPage,
  AgentWorkingFolder,
  Fetched,
  JsonValue,
  TaskText,
  Task,
  TaskId,
} from '../contracts';
import { resolveAgentAttachments } from './attachments';
import { requestCancellation } from './cancellation';
import { TaskMailbox, type MailboxTaker } from './mailbox';
import { assertChoice, choiceFields, taskChoice } from './model-choice';
import { forwardFollowUp, steeringBackend, settleUnanswered } from './follow-up';
import {
  requestFingerprint,
  resumeAgentTask,
  acceptedFolder,
  previewFolder,
  type TaskSubmissionOptions,
  type AgentTargetOptions,
} from './folder';
import { TaskLifecycle } from './lifecycle';
import {
  closedTaskResult,
  markModelTaskResult,
  observedState,
  protectedState,
  storedTaskResult,
  terminal,
  usageFields,
} from './metadata';
import type {
  AgentTaskPorts,
  AgentTaskCollaborationPort,
  StoredTaskResult,
  TaskLaunch,
} from './ports';
import { activityData } from './presentation';
import { inspectTarget, optionalTarget, taskSender, type Target } from './target';
import { agentCallTranscript } from './transcript';

function submittedBy({ owner, topic }: TaskSubmissionOptions = {}) {
  return {
    ...(owner ? { requester: owner } : {}),
    ...(topic ? { topic: normalizeTopic(topic) } : {}),
  };
}

export class AgentTasks extends TaskLifecycle {
  private readonly mailbox: TaskMailbox;
  constructor(
    ports: AgentTaskPorts,
    private readonly collaboration: AgentTaskCollaborationPort,
  ) {
    super(ports);
    settleUnanswered(ports.store, ports.sessionId);
    this.mailbox = new TaskMailbox(ports, {
      task: (id) => this.task(id),
      write: (id, state, data) => this.write(id, state, data),
    });
    const snapshot = ports.store.snapshot(ports.sessionId);
    for (const task of snapshot.tasks) {
      // Nothing of a waiting task was ever started, so it goes on waiting.
      if (task.state === 'queued' && task.data.mailbox) {
        this.mailbox.watch(parseId('task', task.id));
        continue;
      }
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
    ports.inputs.expireUnlinked(snapshot.requests, collaboration);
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
      ...optionalTarget(options),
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
  names(): string[] {
    return [...this.targets.keys()];
  }
  /** Fails with the configured names before any other argument of a request is read. */
  assertConfigured(name: string): void {
    this.target(name);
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
    attachments: import('../contracts').AttachmentId[] = [],
    options?: TaskSubmissionOptions,
  ): AgentAcceptance {
    const target = this.target(name);
    let launch: TaskLaunch | undefined;
    let waits = false;
    const accepted = this.ports.store.mutate(
      options?.scope ?? `agent:${this.ports.sessionId}`,
      key,
      requestFingerprint(name, prompt, attachments, options),
      () => {
        const resume = this.resumeReference(name, target, options);
        const choice = taskChoice(options?.choice, resume?.choice);
        assertChoice(name, target, choice);
        const location = acceptedFolder(
          target.workingFolders,
          options?.workingFolder,
          resume?.folder,
        );
        const files = resolveAgentAttachments(attachments, this.ports.attachments);
        if (!target.mailbox)
          launch = {
            key,
            attachments: files,
            ...(resume ? { resumeSessionId: resume.reference } : {}),
          };
        const taskId = parseId('task', this.ports.ids.next('task'));
        const title = taskTitle(prompt, name);
        const { executionRoute } = target;
        this.write(taskId, 'starting', {
          agentId: target.id,
          agent: name,
          executionRoute,
          ...taskSender(target),
          ...submittedBy(options),
          createdAt: this.ports.clock.now(),
          title,
          output: '',
          attachments,
          noticePending: false,
          ...location,
          ...(choice ? { choice } : {}),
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
        if (target.mailbox) {
          this.mailbox.accept(taskId, target.mailbox);
          waits = true;
        }
        return {
          state: 'accepted',
          taskId,
          startState: target.mailbox ? 'queued' : 'starting',
          executionRoute,
          ...(location.workingFolder ? { workingFolder: location.workingFolder } : {}),
        } as const;
      },
    );
    if (waits) this.ports.attention.ready('pause');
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
  result(taskId: TaskId): StoredTaskResult {
    return storedTaskResult(this.task(taskId), this.ports.queuedNotice);
  }

  async tasks(offset = 0, forModel = false, fetched?: Fetched): Promise<AgentTaskPage> {
    const { tasks, total } = this.ports.store.taskPage(this.ports.sessionId, 10, offset);
    const page = await Promise.all(
      tasks.map(async (task): Promise<StoredTaskResult> => {
        const id = parseId('task', task.id);
        try {
          return await this.status(id, forModel, fetched);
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
    if (!target) return this.modelResult(this.result(taskId), forModel);
    const result = await target.backend.result(taskId);
    return this.modelResult(this.refresh(task, result), forModel);
  }
  private modelResult(
    result: StoredTaskResult,
    forModel: boolean,
    fetched?: Fetched,
  ): StoredTaskResult {
    if (forModel && !this.closed)
      markModelTaskResult(this.collaboration, this.ports.sessionId, result, fetched);
    return result;
  }
  statusFor(taskId: TaskId, principal: string): Promise<StoredTaskResult> {
    const task = this.task(taskId);
    if (!principal || task.data['requester'] || task.data['principal'] !== principal)
      throw new Error('Task not found');
    return this.status(taskId);
  }
  async status(taskId: TaskId, forModel = false, fetched?: Fetched): Promise<StoredTaskResult> {
    const task = this.task(taskId);
    const target = this.observationTarget(task);
    if (!target) return this.modelResult(this.result(taskId), forModel, fetched);
    if (task.state === 'cancel_requested' && task.data['backendGen'] === undefined)
      return this.result(taskId);
    const state = await target.backend.status(taskId);
    const result = await target.backend.result(taskId);
    // The later result can establish completion or loss without a backend event.
    const resultSettled = terminal(result.state) || result.state === 'unknown';
    const observed = !terminal(state) && resultSettled ? result.state : state;
    const current = this.refresh(task, { ...result, state: observed });
    return this.modelResult(current, forModel, fetched);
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
      ...choiceFields(result),
      silenceMs: result.silenceMs ?? null,
      ...activityData(result),
    });
    if (terminal(state)) this.ports.inputs.expireTask(before.id);
    return this.result(before.id);
  }
  /** Hands a waiting task to a session. False when it no longer waits. */
  take(taskId: TaskId, holder: string, by: MailboxTaker): boolean {
    const target = this.targets.get(this.task(taskId).data.agent);
    if (this.closed || !target?.mailbox) return false;
    return this.mailbox.take(taskId, holder, by, target.mailbox.silenceMs);
  }
  heard(taskId: TaskId): void {
    const silenceMs = this.targets.get(this.task(taskId).data.agent)?.mailbox?.silenceMs;
    if (silenceMs) this.mailbox.heard(taskId, silenceMs);
  }
  turn(taskId: TaskId, turn: string): void {
    this.mailbox.turn(taskId, turn);
  }
  report(taskId: TaskId, outcome: 'completed' | 'failed' | 'unknown', text: string) {
    this.mailbox.report(taskId, outcome, text);
    return this.result(taskId);
  }
  async cancel(taskId: TaskId): Promise<'requested'> {
    const task = this.task(taskId);
    if (task.data.mailbox) {
      this.mailbox.cancel(taskId);
      return 'requested';
    }
    if (['completed', 'failed', 'cancelled', 'unknown'].includes(task.state)) return 'requested';
    this.write(taskId, 'cancel_requested', task.data);
    this.ports.inputs.expireTask(taskId);
    try {
      await this.target(task.data.agent).backend.cancel(taskId);
    } catch {
      // The task can have ended or gained a follow-up while the cancellation was pending.
      const current = this.task(taskId);
      if (!terminal(current.state))
        this.write(taskId, 'unknown', { ...current.data, noticePending: true });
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
        now: () => this.ports.clock.now(),
        closed: () => this.closed,
      },
      taskId,
      prompt,
      voiceCallId,
    );
  }
  close(): void {
    this.starts.forEach((stop) => stop());
    this.starts.clear();
    this.mailbox.stop();
    for (const target of this.targets.values()) {
      this.disconnect(target);
      target.backend.close();
      target.unsubscribe();
    }
    this.closed = true;
  }
}
