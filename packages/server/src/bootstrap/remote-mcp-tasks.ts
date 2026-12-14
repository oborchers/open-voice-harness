import { externalEnvelope, type Messages, type Store } from '@ovh/core';
import { diagnosticMessage, textPage } from '@ovh/core/contracts';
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
const retryPoll = 5000;
const pageSize = 10;
const resultPageSize = 16000;

interface RemoteTaskOptions {
  store: Store;
  sessionId: SessionId;
  clock: Clock;
  scheduler: Scheduler;
  client(server: string): McpClient | undefined;
}

/** Restorable polling belongs to the conversation and has its own shutdown signal. */
export class RemoteMcpTasks implements McpTaskPort {
  private readonly abort = new AbortController();
  private readonly timers = new Map<string, () => void>();
  private messages!: Messages;
  constructor(private readonly options: RemoteTaskOptions) {}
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
    if (call) this.journal.save(call, { ...target, input, state: 'dispatching' });
  }
  accept(callId: string, target: McpTaskTarget, receipt: McpTaskReceipt): string {
    const id = this.options.store.transaction(() => {
      const call = this.read(callId);
      if (!call) return callId;
      const prior = call.data.remoteTask;
      const task: RemoteMcpTask = {
        ...prior,
        ...target,
        state: 'working',
        taskId: receipt.taskId,
        ...pollTime(this.options.clock, receipt),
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
    const call = this.read(callId);
    if (call?.data.remoteTask?.state !== 'dispatching') return;
    if (retry) this.schedule(callId, retryPoll);
    else this.journal.save(call);
  }
  list(offset: number): JsonValue {
    const calls = this.journal.pending(this.options.sessionId, pageSize + 1, offset);
    return {
      tasks: calls.slice(0, pageSize).map((call) => {
        const task = call.data.remoteTask!;
        return {
          callId: call.id,
          server: task.server,
          tool: task.tool,
          state: task.state,
          taskId: task.taskId ?? null,
          // The original arguments help users distinguish questions to the same session.
          input: task.input ?? null,
        };
      }),
      nextOffset: calls.length > pageSize ? offset + pageSize : null,
    };
  }
  async cancel(callId: string): Promise<JsonValue> {
    const task = this.open(callId)?.task;
    if (!task?.taskId) return { status: 'unavailable' };
    const client = this.clientFor(task);
    if (!client) return { status: 'unavailable', reason: 'MCP server or account changed' };
    const status = await client.cancelTask(task.taskId, this.abort.signal);
    this.abort.signal.throwIfAborted();
    if (status !== 'ok') return { status: 'failed', reason: `MCP task cancellation ${status}` };
    this.finish(callId, 'cancelled');
    return { status: 'cancelled', taskId: task.taskId };
  }
  result(callId: string, offset: number): JsonValue | undefined {
    const result = this.current(callId)?.result;
    if (result === undefined) return;
    const json = JSON.stringify(result);
    const { end, text } = textPage(json, offset, resultPageSize);
    return {
      resultId: callId,
      output: text,
      total: json.length,
      nextOffset: end < json.length ? end : null,
    };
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
  private clientFor(task: RemoteMcpTask): McpClient | undefined {
    const client = this.options.client(task.server);
    if (client?.taskAccount() === task.account) return client;
  }
  private schedule(callId: string, retry?: number): void {
    if (this.abort.signal.aborted || this.timers.has(callId)) return;
    const task = this.open(callId)?.task;
    if (!task) return;
    const remaining = task.nextPollAt
      ? Date.parse(task.nextPollAt) - Date.parse(this.options.clock.now())
      : 0;
    const cancel = this.options.scheduler.after(retry ?? Math.max(0, remaining), () => {
      this.timers.delete(callId);
      void this.poll(callId).catch((error: unknown) => this.pollFailed(callId, error));
    });
    this.timers.set(callId, cancel);
  }
  private async poll(callId: string): Promise<void> {
    const task = this.open(callId)?.task;
    if (!task) return;
    const client = this.clientFor(task);
    if (!client) {
      this.finish(callId, 'unknown', { reason: 'MCP server or account changed' });
      return;
    }
    if (!task.taskId) return this.recover(callId, client, task);
    const response = await client.getTask(task.taskId, this.abort.signal);
    this.abort.signal.throwIfAborted();
    if (response.status === 'ok') {
      this.observe(callId, task, client, response.task);
      return;
    }
    if ((response.status === 'rejected' && response.code === -32602) || this.expired(task))
      this.finish(callId, 'expired');
    else if (response.status === 'invalid' || response.status === 'rejected')
      this.finish(callId, 'unknown', { reason: 'MCP task status could not be verified' });
    else this.schedule(callId, retryPoll);
  }
  private expired(task: RemoteMcpTask): boolean {
    return (
      task.expiresAt != null && Date.parse(task.expiresAt) <= Date.parse(this.options.clock.now())
    );
  }
  private async recover(callId: string, client: McpClient, task: RemoteMcpTask): Promise<void> {
    const response = await client.repeatTask(task.tool, task.input!, this.abort.signal);
    this.abort.signal.throwIfAborted();
    if (response.status === 'unavailable') {
      this.schedule(callId, retryPoll);
      return;
    }
    const receipt = response.status === 'ok' ? mcpTaskReceipt(response.reply) : undefined;
    if (receipt) this.accept(callId, task, receipt);
    else
      this.finish(callId, 'unknown', { reason: 'MCP task acknowledgement could not be recovered' });
  }
  private observe(callId: string, task: RemoteMcpTask, client: McpClient, reply: PollResult): void {
    if (reply.status === 'completed')
      this.finish(callId, reply.status, client.redact(reply.result));
    else if (reply.status === 'failed')
      this.finish(callId, reply.status, client.redact(reply.error));
    else if (reply.status === 'cancelled') this.finish(callId, reply.status);
    else {
      const open = this.open(callId);
      if (!open) return;
      this.journal.save(open.call, {
        ...task,
        ...pollTime(this.options.clock, reply),
        state: reply.status,
      });
      this.schedule(callId);
    }
  }
  private finish(callId: string, state: RemoteMcpTask['state'], result?: JsonValue): void {
    const { store, clock, sessionId } = this.options;
    store.transaction(() => {
      const open = this.open(callId);
      if (!open) return;
      const { call, task } = open;
      this.journal.save(call, { ...task, state, ...(result === undefined ? {} : { result }) });
      const json = result === undefined ? '' : JSON.stringify(result);
      const output = json.length <= resultPageSize ? result : this.result(callId, 0);
      this.messages.toolResult(
        `${task.server}/${task.tool}`,
        externalEnvelope(store, sessionId, {
          id: callId,
          kind: 'tool_result',
          source: source(task),
          time: clock.now(),
          text: JSON.stringify({ taskId: task.taskId, callId, status: state, result: output }),
        }),
      );
    });
    this.timers.get(callId)?.();
    this.timers.delete(callId);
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
    this.schedule(callId, retryPoll);
  }
}

type PollResult = Extract<Awaited<ReturnType<McpClient['getTask']>>, { status: 'ok' }>['task'];

function pending(task: RemoteMcpTask): boolean {
  return ['dispatching', 'working', 'input_required'].includes(task.state);
}
function source(task: McpTaskTarget): string {
  return `mcp:${task.server}/${task.tool}`;
}
function pollTime(clock: Clock, receipt: McpTaskReceipt) {
  const expiry = receipt.ttlMs === null ? NaN : Date.parse(receipt.createdAt) + receipt.ttlMs;
  return {
    nextPollAt: new Date(
      Date.parse(clock.now()) + Math.max(1, receipt.pollIntervalMs ?? defaultPoll),
    ).toISOString(),
    expiresAt: Number.isFinite(expiry) ? new Date(expiry).toISOString() : null,
  };
}
