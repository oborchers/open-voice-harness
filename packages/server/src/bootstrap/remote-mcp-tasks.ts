import { conversationId, extractResultImages, type Messages, type Store } from '@ovh/core';
import { diagnosticMessage, parseId } from '@ovh/core/contracts';
import type {
  Clock,
  JsonValue,
  McpTaskPort,
  McpTaskReceipt,
  McpTaskTarget,
  RemoteMcpTask,
  ResultImageKeeper,
  Scheduler,
  SessionId,
  TranscriptAttachment,
} from '@ovh/core/contracts';
import { mcpTaskReceipt, type McpClient } from '@ovh/tools';
import { fields, noticeText } from './remote-mcp-text';
import {
  cancelTask,
  taskOutcome,
  type PollResult,
  type TaskEnd,
  type TaskOutcome,
  type TaskPollResponse,
} from './remote-mcp-end';
import { remoteNotice, type NoticeState } from './remote-mcp-notice';
import {
  nextPoll,
  nextTime,
  pollDelay,
  quietTime,
  restartDelay,
  retryDelay,
  sameTask,
} from './remote-mcp-pace';
import {
  confirmed,
  deadline,
  notSentView,
  pending,
  resultPage,
  source,
  taskView,
} from './remote-mcp-views';

const pollTimeout = 60000;
const maxTimerDelay = 2 ** 31 - 1;
const pageSize = 10;

type TaskClient = Pick<
  McpClient,
  'taskAccount' | 'taskEndpoint' | 'getTask' | 'repeatTask' | 'cancelTask' | 'redact'
>;

interface RemoteTaskOptions {
  store: Store;
  sessionId: SessionId;
  clock: Clock;
  scheduler: Scheduler;
  client(server: string): TaskClient | undefined;
}

/** Restorable polling belongs to the conversation and has its own shutdown signal. */
export class RemoteMcpTasks implements McpTaskPort {
  private readonly abort = new AbortController();
  private readonly timers = new Map<string, () => void>();
  /** The last thrown error of each open task, so that a repeat adds no entry. */
  private readonly failures = new Map<string, string>();
  /** Calls with a status request under way. */
  private readonly asking = new Set<string>();
  private messages!: Messages;
  private keepImage!: ResultImageKeeper;
  /** Whether a call runs in the conversation, so that a caller waits for answers. */
  private inCall = () => false;
  constructor(private readonly options: RemoteTaskOptions) {}
  private conversation(): string {
    return conversationId(this.options.sessionId);
  }
  private scope(callId: string) {
    return { callId, conversationId: this.conversation() };
  }
  private get journal() {
    return this.options.store.remoteMcp;
  }
  start(messages: Messages, keepImage: ResultImageKeeper, inCall?: () => boolean): void {
    this.messages = messages;
    this.keepImage = keepImage;
    if (inCall) this.inCall = inCall;
    for (const call of this.journal.pending(this.options.sessionId))
      // A request without a receipt is repeated at once, as the other system may still wait for it.
      this.schedule(call.id, undefined, call.data.remoteTask!.taskId ? restartDelay(call.id) : 0);
  }
  /** Asks once right away, as when a call starts or the model asks for the status. */
  check(callIds?: readonly string[]): void {
    const ids = callIds ?? this.journal.pending(this.options.sessionId).map(({ id }) => id);
    for (const id of ids) {
      // Without a handle a request repeats the call itself, which keeps its own pace.
      if (this.asking.has(id) || !this.open(id)?.task.taskId) continue;
      this.stop(id);
      this.schedule(id, this.options.clock.now());
    }
  }
  private stop(callId: string): void {
    this.timers.get(callId)?.();
    this.timers.delete(callId);
  }
  close(): void {
    this.abort.abort();
    this.timers.forEach((cancel) => cancel());
    this.timers.clear();
  }
  private read(callId: string) {
    return this.journal.read(this.options.sessionId, callId);
  }
  prepare(callId: string, target: McpTaskTarget, input: JsonValue): void {
    const call = this.read(callId);
    if (call)
      this.journal.save(call, {
        ...target,
        input,
        state: 'dispatching',
        createdAt: this.options.clock.now(),
      });
  }
  accept(
    callId: string,
    { server, endpoint, account, tool }: McpTaskTarget,
    receipt: McpTaskReceipt,
  ): string {
    const id = this.options.store.transaction(() => {
      const call = this.read(callId);
      const current = call?.data.remoteTask;
      // A receipt that arrives after the task ended changes nothing.
      if (!call || (current && !pending(current))) return callId;
      const input = call.data.remoteTask?.input;
      const now = this.options.clock.now();
      const task: RemoteMcpTask = {
        ...(input === undefined ? {} : { input }),
        server,
        endpoint,
        account,
        tool,
        state: 'working',
        taskId: receipt.taskId,
        createdAt: receipt.createdAt,
        changedAt: now,
        ...nextPoll(receipt, { createdAt: receipt.createdAt, changedAt: now }, now, this.inCall()),
      };
      const known = this.journal.known(call.sessionId, task);
      if (known && known !== callId) {
        this.journal.save(call);
        return known;
      }
      this.journal.save(confirmed(call), task);
      return callId;
    });
    this.schedule(id);
    return id;
  }
  settleDispatch(callId: string, retry: boolean): boolean {
    if (this.abort.signal.aborted) return false;
    const call = this.read(callId);
    if (call?.data.remoteTask?.state !== 'dispatching') return false;
    if (retry) this.retry(callId, false);
    else this.journal.save(call);
    return retry;
  }
  list(offset: number): JsonValue {
    const calls = this.journal.pending(this.options.sessionId, pageSize + 1, offset);
    this.check(calls.slice(0, pageSize).map(({ id }) => id));
    return {
      tasks: calls.slice(0, pageSize).map((call) => taskView(call.id, call.data.remoteTask!)),
      nextOffset: calls.length > pageSize ? offset + pageSize : null,
    };
  }
  detail(callId: string, offset: number): JsonValue {
    const task = this.current(callId);
    if (!task) return notSentView(callId, this.read(callId)?.data) ?? { status: 'unavailable' };
    if (pending(task)) this.check([callId]);
    const result = resultPage(callId, task, offset) ?? null;
    this.conveyed(callId);
    // The same bounded text that reached the model as the outcome. A cut ends with the way to the rest.
    const text =
      !pending(task) && offset === 0 ? noticeText(callId, task.state, task.result) : undefined;
    return { task: taskView(callId, task), ...(text === undefined ? {} : { text }), result };
  }
  /**
   * Ends an open task. Only the server's status makes it cancelled. A user's request also ends a
   * task that the server cannot be reached for, with an unknown outcome.
   */
  async cancel(callId: string, byUser = false): Promise<TaskEnd> {
    const task = this.open(callId)?.task;
    if (!task || (!task.taskId && !byUser)) return { status: 'unavailable' };
    const ports = { ...this.options, signal: this.abort.signal, scope: this.scope(callId) };
    const ended = await cancelTask(task, this.options.client(task.server), byUser, ports);
    if ('refused' in ended) return ended.refused;
    this.finish(callId, ended.outcome.state, ended.outcome.result);
    // A status check can settle the task while the cancellation waits.
    const status = (this.current(callId)?.state ?? ended.outcome.state) as TaskEnd['status'];
    return { status, ...(task.taskId ? { taskId: task.taskId } : {}) };
  }
  result(callId: string, offset: number): JsonValue | undefined {
    const task = this.current(callId);
    if (!task) return;
    const page = resultPage(callId, task, offset);
    if (page) this.conveyed(callId);
    return page;
  }
  private conveyed(callId: string): void {
    const { store, sessionId } = this.options;
    store.inbox.read.conveyedOutcome(sessionId, parseId('call', callId), 'mcp_result');
  }
  resultSource(callId: string): string | undefined {
    const task = this.current(callId);
    if (task?.result !== undefined) return source(task);
  }
  private current(callId: string): RemoteMcpTask | undefined {
    const call = this.read(callId);
    return call?.data.remoteTask;
  }
  private open(callId: string) {
    const call = this.read(callId);
    const task = call?.data.remoteTask;
    if (task && pending(task)) return { call, task };
  }
  private retry(callId: string, waitingForAuth: boolean): void {
    const open = this.open(callId);
    if (!open) return;
    const { call, task } = open;
    const count = task.retries ?? 0;
    const data = { ...task };
    delete data.waitingForAuth;
    const now = Date.parse(this.options.clock.now());
    // A server that stays away is asked no more often than one that reports no change.
    const delay = task.taskId
      ? Math.max(
          retryDelay(count),
          pollDelay(task.pollIntervalMs, quietTime(task, now), this.inCall()),
        )
      : retryDelay(count);
    const next: RemoteMcpTask = {
      ...data,
      retries: count + 1,
      nextPollAt: nextTime(task, delay, now),
      ...(waitingForAuth ? { waitingForAuth: true } : {}),
    };
    // Only the first failure and another kind of failure are a change.
    if (count && !!task.waitingForAuth === waitingForAuth) this.journal.note(call, next);
    else this.journal.save(call, next);
    this.schedule(callId);
  }
  private schedule(callId: string, at?: string, spread = 0): void {
    if (this.abort.signal.aborted || this.timers.has(callId)) return;
    const task = this.open(callId)?.task;
    if (!task) return;
    const now = Date.parse(this.options.clock.now());
    const due = at ?? task.nextPollAt;
    const remaining = due ? Date.parse(due) - now : 0;
    const delay = Math.min(maxTimerDelay, remaining > 0 ? remaining : spread);
    const cancel = this.options.scheduler.after(delay, () => {
      this.timers.delete(callId);
      if (remaining > delay) return this.schedule(callId, at);
      this.asking.add(callId);
      void this.poll(callId)
        .catch((error: unknown) => this.pollFailed(callId, error))
        .finally(() => this.asking.delete(callId));
    });
    this.timers.set(callId, cancel);
  }
  private async poll(callId: string): Promise<void> {
    const task = this.open(callId)?.task;
    if (!task) return;
    const timeout = task.taskId
      ? pollTimeout
      : deadline(task.createdAt) - Date.parse(this.options.clock.now());
    if (timeout <= 0) {
      this.finish(callId, 'unknown', { reason: 'MCP task acknowledgement could not be recovered' });
      return;
    }
    const client = this.options.client(task.server);
    if (client && client.taskEndpoint() !== task.endpoint) {
      this.finish(callId, 'unknown', { reason: 'MCP server or account changed' });
      return;
    }
    const account = client?.taskAccount();
    if (!client || account === undefined) return this.retry(callId, true);
    if (!task.taskId && account !== task.account) {
      this.finish(callId, 'unknown', { reason: 'MCP server or account changed' });
      return;
    }
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(timeout)]);
    if (!task.taskId) return this.recover(callId, client, task, signal);
    const response = await client.getTask(task.taskId, signal, this.scope(callId));
    this.abort.signal.throwIfAborted();
    this.settlePoll(callId, task, client, response, account);
  }
  private settlePoll(
    callId: string,
    task: RemoteMcpTask,
    client: TaskClient,
    response: TaskPollResponse,
    account: string,
  ): void {
    if (response.status === 'ok') {
      // A server can confirm ownership of a known handle after an OAuth login rotates the grant.
      this.observe(callId, { ...task, account }, client, response.task);
      return;
    }
    if (account !== task.account && response.status === 'rejected')
      this.finish(callId, 'unknown', { reason: 'MCP task is unavailable to the current account' });
    else if (response.status === 'rejected' && response.code === -32602)
      this.finish(
        callId,
        'expired',
        client.redact({ code: response.code, message: response.message }),
      );
    else if (response.status === 'invalid' || response.status === 'rejected')
      this.finish(callId, 'unknown', { reason: 'MCP task status could not be verified' });
    else this.retry(callId, response.status === 'needs auth');
  }
  private async recover(
    callId: string,
    client: TaskClient,
    task: RemoteMcpTask,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await client.repeatTask(
      task.tool,
      task.input!,
      signal,
      callId,
      this.conversation(),
    );
    this.abort.signal.throwIfAborted();
    if (response.status === 'unavailable' || response.status === 'needs auth') {
      this.retry(callId, response.status === 'needs auth');
      return;
    }
    const reply = response.status === 'ok' ? response.reply : undefined;
    const receipt = reply === undefined ? undefined : mcpTaskReceipt(reply);
    if (receipt) this.accept(callId, task, receipt);
    // A peer that already finished the request answers the repeat with its stored result.
    else if (fields(reply)['resultType'] === 'complete')
      this.finish(callId, fields(reply)['isError'] === true ? 'failed' : 'completed', reply);
    else
      this.finish(callId, 'unknown', { reason: 'MCP task acknowledgement could not be recovered' });
  }
  private observe(
    callId: string,
    task: RemoteMcpTask,
    client: TaskClient,
    reply: PollResult,
  ): void {
    const open = this.open(callId);
    if (!open) return;
    const now = this.options.clock.now();
    const answered = { polls: (task.polls ?? 0) + 1, lastAnsweredAt: now };
    const outcome = taskOutcome(reply, client.redact.bind(client));
    if (outcome) {
      // The last answer counts like every other one.
      this.journal.note(open.call, { ...open.task, ...answered });
      return this.finish(callId, outcome.state, outcome.result, task.account);
    }
    const state = reply.status as 'working' | 'input_required';
    const data = { ...task };
    delete data.retries;
    delete data.waitingForAuth;
    const changedAt = state === open.task.state ? (task.changedAt ?? task.createdAt) : now;
    const next: RemoteMcpTask = {
      ...data,
      ...nextPoll(
        // A reply without an interval leaves the last one in force.
        { ...reply, pollIntervalMs: reply.pollIntervalMs ?? task.pollIntervalMs },
        { createdAt: task.createdAt, changedAt },
        now,
        this.inCall(),
      ),
      state,
      changedAt,
      ...answered,
    };
    if (sameTask(open.task, { ...next, account: task.account })) this.journal.note(open.call, next);
    else
      this.options.store.transaction(() => {
        this.journal.save(open.call, next);
        if (state === 'input_required' && task.state !== state) this.notice(callId, task, state);
      });
    this.schedule(callId);
  }
  private finish(
    callId: string,
    state: TaskOutcome['state'] | 'expired',
    result?: JsonValue,
    account?: string,
  ): void {
    const { store } = this.options;
    store.transaction(() => {
      const open = this.open(callId);
      if (!open) return;
      const { call, task } = open;
      const data = { ...task, state, account: account ?? task.account };
      delete data.waitingForAuth;
      const kept = result === undefined ? undefined : extractResultImages(result, this.keepImage);
      // A repeat answered with its stored result confirms the delivery as a receipt does.
      const owner = state === 'completed' || state === 'failed' ? confirmed(call) : call;
      this.journal.save(owner, kept === undefined ? data : { ...data, result: kept.value });
      this.notice(callId, task, state, kept?.value, kept?.attachments);
    });
    this.stop(callId);
    this.failures.delete(callId);
  }
  private notice(
    callId: string,
    task: RemoteMcpTask,
    state: NoticeState,
    result?: JsonValue,
    attachments?: TranscriptAttachment[],
  ): void {
    const ports = { ...this.options, messages: this.messages };
    remoteNotice(ports, { callId, task, state, result, attachments });
  }
  private pollFailed(callId: string, error: unknown): void {
    if (this.abort.signal.aborted) return;
    const { store, sessionId } = this.options;
    const message = diagnosticMessage(error);
    if (this.failures.get(callId) !== message) {
      this.failures.set(callId, message);
      store.diagnostic(sessionId, 'mcp.task_poll_failed', { callId }, 'error', message);
    }
    this.retry(callId, false);
  }
}
