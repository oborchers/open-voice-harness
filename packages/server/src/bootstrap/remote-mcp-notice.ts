import { externalEnvelope, type Messages, type Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  Clock,
  JsonValue,
  RemoteMcpTask,
  SessionId,
  TranscriptAttachment,
} from '@ovh/core/contracts';
import { detailText, noticeText, reportedSender } from './remote-mcp-text';
import { source } from './remote-mcp-views';

export type NoticeState = Exclude<RemoteMcpTask['state'], 'dispatching' | 'working'>;

/** Puts a change of a task on the back channel of its conversation. */
export function remoteNotice(
  ports: { store: Store; clock: Clock; sessionId: SessionId; messages: Messages },
  change: {
    callId: string;
    task: RemoteMcpTask;
    state: NoticeState;
    result: JsonValue | undefined;
    attachments: TranscriptAttachment[] | undefined;
  },
): void {
  const { store, clock, sessionId, messages } = ports;
  const { callId, task, state, result, attachments } = change;
  const sender = reportedSender(result);
  messages.toolResult(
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
      ...(sender && { sender }),
      tool: task.tool,
      state,
      detail: result === undefined ? `Call ID: ${callId}` : detailText(callId, result),
    },
    attachments,
  );
}
