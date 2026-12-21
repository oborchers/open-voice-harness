import {
  conversationId,
  externalEnvelope,
  markInboxRead,
  type Messages,
  type Store,
} from '@ovh/core';
import { diagnosticMessage, parseId, textPage } from '@ovh/core/contracts';
import type {
  Clock,
  JsonValue,
  McpTaskPort,
  McpTaskReceipt,
  McpTaskTarget,
  RemoteMcpTask,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';
import { mcpTaskReceipt, type McpClient } from '@ovh/tools';

const defaultPoll = 1000;
const minPoll = 250;
const retryPoll = 5000;
const maxRetryPoll = 60000;
const firstDay = 24 * 60 * 60 * 1000;
const longPollInterval = 15 * 60 * 1000;
const pollTimeout = 60000;
const maxTimerDelay = 2 ** 31 - 1;
const pageSize = 10;
const resultPageSize = 16000;

type TaskClient = Pick<
  McpClient,
  'taskAccount' | 'taskEndpoint' | 'getTask' | 'repeatTask' | 'cancelTask' | 'redact'
>;
type NoticeState = Exclude<RemoteMcpTask['state'], 'dispatching' | 'working'>;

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
  private messages!: Messages;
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
  start(messages: Messages): void {
    this.messages = messages;
    for (const call of this.journal.pending(this.options.sessionId)) this.schedule(call.id);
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
      if (!call) return callId;
      const input = call.data.remoteTask?.input;
      const task: RemoteMcpTask = {
        ...(input === undefined ? {} : { input }),
        server,
        endpoint,
        account,
        tool,
        state: 'working',
        taskId: receipt.taskId,
        createdAt: receipt.createdAt,
        ...this.nextPoll(receipt, receipt.createdAt),
      };
      const known = this.journal.known(call.sessionId, task);
      if (known && known !== callId) {
        this.journal.save(call);
        return known;
      }
      this.journal.save(call, task);
      return callId;
    });
    this.schedule(id);
    return id;
  }
  settleDispatch(callId: string, retry: boolean): void {
    if (this.abort.signal.aborted) return;
    const call = this.read(callId);
    if (call?.data.remoteTask?.state !== 'dispatching') return;
    if (retry) this.retry(callId, false);
    else this.journal.save(call);
  }
  list(offset: number): JsonValue {
    const calls = this.journal.pending(this.options.sessionId, pageSize + 1, offset);
    return {
      tasks: calls.slice(0, pageSize).map((call) => taskView(call.id, call.data.remoteTask!)),
      nextOffset: calls.length > pageSize ? offset + pageSize : null,
    };
  }
  detail(callId: string, offset: number): JsonValue {
    const task = this.current(callId);
    if (!task) return { status: 'unavailable' };
    const result = this.resultPage(callId, task, offset) ?? null;
    this.markResultRead(callId);
    // The same bounded text that reached the model as the outcome. A cut ends with the way to the rest.
    const text =
      !pending(task) && offset === 0 ? noticeText(callId, task.state, task.result) : undefined;
    return { task: taskView(callId, task), ...(text === undefined ? {} : { text }), result };
  }
  async cancel(callId: string): Promise<JsonValue> {
    const task = this.open(callId)?.task;
    if (!task?.taskId) return { status: 'unavailable' };
    const client = this.options.client(task.server);
    if (client?.taskAccount() !== task.account)
      return { status: 'unavailable', reason: 'MCP task account is unavailable' };
    const status = await client.cancelTask(task.taskId, this.abort.signal, this.scope(callId));
    this.abort.signal.throwIfAborted();
    if (status !== 'ok') return { status: 'failed', reason: `MCP task cancellation ${status}` };
    this.finish(callId, 'cancelled');
    return { status: 'cancelled', taskId: task.taskId };
  }
  result(callId: string, offset: number): JsonValue | undefined {
    const task = this.current(callId);
    if (!task) return;
    const page = this.resultPage(callId, task, offset);
    if (page) this.markResultRead(callId);
    return page;
  }
  private resultPage(callId: string, task: RemoteMcpTask, offset: number): JsonValue | undefined {
    if (task.result === undefined) return;
    const json = JSON.stringify(task.result);
    const { end, text } = textPage(json, offset, resultPageSize);
    return {
      resultId: callId,
      output: text,
      total: json.length,
      nextOffset: end < json.length ? end : null,
    };
  }
  private markResultRead(callId: string): void {
    const { store, sessionId } = this.options;
    const entry = store.inbox.outcomeRevision(sessionId, parseId('call', callId));
    if (entry) markInboxRead(store, sessionId, [entry]);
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
  private nextPoll(receipt: McpTaskReceipt, createdAt: string) {
    // Keep the advertised retention time in the journal. Status comes from the server.
    const expiry = receipt.ttlMs === null ? null : Date.parse(receipt.createdAt) + receipt.ttlMs;
    return {
      nextPollAt: this.nextTime(
        { createdAt, taskId: receipt.taskId },
        Math.max(minPoll, receipt.pollIntervalMs ?? defaultPoll),
      ),
      expiresAt: expiry === null ? null : new Date(expiry).toISOString(),
    };
  }
  private nextTime(task: Pick<RemoteMcpTask, 'createdAt' | 'taskId'>, delay: number): string {
    const now = Date.parse(this.options.clock.now());
    const firstDayEnd = deadline(task.createdAt);
    if (!task.taskId) return new Date(Math.min(now + delay, firstDayEnd)).toISOString();
    const interval = now >= firstDayEnd ? Math.max(delay, longPollInterval) : delay;
    return new Date(now + interval).toISOString();
  }
  private retry(callId: string, waitingForAuth: boolean): void {
    const open = this.open(callId);
    if (!open) return;
    const { call, task } = open;
    const count = task.retries ?? 0;
    const delay = Math.min(maxRetryPoll, retryPoll * 2 ** count);
    const data = { ...task };
    delete data.waitingForAuth;
    this.journal.save(call, {
      ...data,
      retries: count + 1,
      nextPollAt: this.nextTime(task, delay),
      ...(waitingForAuth ? { waitingForAuth: true } : {}),
    });
    this.schedule(callId);
  }
  private schedule(callId: string): void {
    if (this.abort.signal.aborted || this.timers.has(callId)) return;
    const task = this.open(callId)?.task;
    if (!task) return;
    const remaining = task.nextPollAt
      ? Date.parse(task.nextPollAt) - Date.parse(this.options.clock.now())
      : 0;
    const delay = Math.min(maxTimerDelay, Math.max(0, remaining));
    const cancel = this.options.scheduler.after(delay, () => {
      this.timers.delete(callId);
      if (remaining > delay) this.schedule(callId);
      else void this.poll(callId).catch((error: unknown) => this.pollFailed(callId, error));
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
      this.read(callId)?.data.userTranscript ?? {
        sessionId: this.options.sessionId,
        callId: parseId('call', callId),
        requestedAt: task.createdAt,
        since: task.createdAt,
        sinceSequence: null,
        entries: [],
        none: true,
      },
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
    if (reply.status === 'completed')
      this.finish(callId, reply.status, client.redact(reply.result), task.account);
    else if (reply.status === 'failed')
      this.finish(callId, reply.status, client.redact(reply.error), task.account);
    else if (reply.status === 'cancelled')
      this.finish(
        callId,
        reply.status,
        reply.statusMessage ? client.redact({ message: reply.statusMessage }) : undefined,
        task.account,
      );
    else {
      const open = this.open(callId);
      if (!open) return;
      const data = { ...task };
      delete data.retries;
      delete data.waitingForAuth;
      this.options.store.transaction(() => {
        this.journal.save(open.call, {
          ...data,
          ...this.nextPoll(reply, task.createdAt),
          state: reply.status,
        });
        if (reply.status === 'input_required' && task.state !== reply.status)
          this.notice(callId, task, reply.status);
      });
      this.schedule(callId);
    }
  }
  private finish(
    callId: string,
    state: Exclude<NoticeState, 'input_required'>,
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
      this.journal.save(call, result === undefined ? data : { ...data, result });
      this.notice(callId, task, state, result);
    });
    this.timers.get(callId)?.();
    this.timers.delete(callId);
  }
  private notice(
    callId: string,
    task: RemoteMcpTask,
    state: NoticeState,
    result?: JsonValue,
  ): void {
    const { store, clock, sessionId } = this.options;
    this.messages.toolResult(
      task.server,
      externalEnvelope(store, sessionId, {
        id: callId,
        kind: 'tool_result',
        source: source(task),
        time: clock.now(),
        text: noticeText(callId, state, result),
      }),
      {
        kind: 'task_reply',
        callId: parseId('call', callId),
        source: task.server,
        tool: task.tool,
        state,
        detail: result === undefined ? `Call ID: ${callId}` : detailText(callId, result),
      },
    );
  }
  private pollFailed(callId: string, error: unknown): void {
    if (this.abort.signal.aborted) return;
    const { store, sessionId } = this.options;
    store.diagnostic(
      sessionId,
      'mcp.task_poll_failed',
      { callId },
      'error',
      diagnosticMessage(error),
    );
    this.retry(callId, false);
  }
}

type TaskPollResponse = Awaited<ReturnType<McpClient['getTask']>>;
type PollResult = Extract<TaskPollResponse, { status: 'ok' }>['task'];

function detailText(callId: string, result: JsonValue): string {
  const json = JSON.stringify(result);
  if (json.length <= resultPageSize) return json;
  return `Read the full result with mcp_tasks using call_id ${callId}.`;
}

function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function completedText(result: Record<string, JsonValue>): string | undefined {
  const content = result['content'];
  const blocks = Array.isArray(content)
    ? content.flatMap((block) => {
        const { type, text } = fields(block);
        return type === 'text' && typeof text === 'string' && text.trim() ? [text] : [];
      })
    : [];
  return blocks.length ? blocks.join('\n\n') : JSON.stringify(result['structuredContent']);
}

function noticeText(callId: string, state: RemoteMcpTask['state'], result?: JsonValue): string {
  const data = fields(result);
  const readResult = `Read the full result with mcp_tasks using call_id ${callId}.`;
  if (state === 'input_required') return `Task requires input. Call ID: ${callId}.`;
  const text =
    state === 'completed'
      ? (completedText(data) ?? `Task completed. ${readResult}`)
      : statusText(state, data);
  if (text.length <= resultPageSize) return text;
  const page = textPage(text, 0, resultPageSize - readResult.length - 2);
  return `${page.text}\n\n${readResult}`;
}

function statusText(state: RemoteMcpTask['state'], data: Record<string, JsonValue>): string {
  const status = state === 'unknown' ? 'Task outcome could not be verified' : `Task ${state}`;
  const message = data['message'] ?? data['reason'];
  return typeof message === 'string' && message.trim() ? `${status}: ${message}` : `${status}.`;
}

function pending(task: RemoteMcpTask): boolean {
  return ['dispatching', 'working', 'input_required'].includes(task.state);
}
function source(task: McpTaskTarget): string {
  return `mcp:${task.server}/${task.tool}`;
}
function deadline(createdAt: string): number {
  return Date.parse(createdAt) + firstDay;
}
function taskView(callId: string, task: RemoteMcpTask): JsonValue {
  return {
    callId,
    server: task.server,
    tool: task.tool,
    state: task.state,
    taskId: task.taskId ?? null,
    input: task.input ?? null,
    ...(task.waitingForAuth ? { waitingForAuth: true } : {}),
  };
}
