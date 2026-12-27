import { parseId, textPage } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';
import type {
  Call,
  Fetched,
  SessionId,
  JsonValue,
  McpTaskTarget,
  RemoteMcpTask,
  ToolCallData,
} from '@ovh/core/contracts';
import { resultPageSize } from './remote-mcp-text';

const firstDay = 24 * 60 * 60 * 1000;

export function pending(task: RemoteMcpTask): boolean {
  return ['dispatching', 'working', 'input_required'].includes(task.state);
}

/** A call that an abort or a restart left unknown is known once the server has answered. */
export function confirmed<T extends { state?: Call['state'] }>(call: T): T {
  return call.state === 'unknown' ? { ...call, state: 'succeeded' } : call;
}

export function source(task: McpTaskTarget): string {
  return `mcp:${task.server}/${task.tool}`;
}

/** The model got the result of this call. A read through a tool also names it. */
export function conveyResult(
  { store, sessionId }: { store: Store; sessionId: SessionId },
  callId: string,
  fetched?: Fetched,
): void {
  const ref = store.inbox.read.conveyedOutcome(sessionId, parseId('call', callId), 'mcp_result');
  if (ref) fetched?.('mcp_result', [ref]);
}

export function deadline(createdAt: string): number {
  return Date.parse(createdAt) + firstDay;
}

/** What status says about a call whose request provably never left. Undefined for any other call. */
export function notSentView(callId: string, call: ToolCallData | undefined): JsonValue | undefined {
  if (!call?.result) return;
  const saved = JSON.parse(call.result.text) as { delivery?: string; result?: JsonValue };
  const outcome = (saved.result ?? saved) as { delivery?: string; reason?: string };
  if (outcome.delivery !== 'not_sent') return;
  return {
    status: 'not_sent',
    callId,
    tool: call.name,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}

export function taskView(callId: string, task: RemoteMcpTask): JsonValue {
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

export function resultPage(
  callId: string,
  task: RemoteMcpTask,
  offset: number,
): JsonValue | undefined {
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
