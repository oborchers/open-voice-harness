import type { AgentExecutionRoute } from '@ovh/core/contracts';
import { threadItemTarget, type ThreadItem } from './thread';
import { toolDescription, toolStates } from './tool-groups';

export interface RecordedActivity {
  id: string;
  title: string;
  topic?: string;
  source: string | undefined;
  executionRoute?: AgentExecutionRoute;
  status: string;
  /** The line in the transcript. A task outside the loaded history has none. */
  target?: string;
  result: boolean;
}

const confirmedOutcomes = new Set(['completed', 'failed', 'cancelled', 'expired', 'denied']);

function activityId(item: ThreadItem): string | undefined {
  const tool = item.toolEvent;
  if (
    tool?.kind === 'agent_result' ||
    (tool?.kind === 'agent_call' && tool.tool === 'agent_submit')
  )
    return item.taskId;
  if (item.remoteTask) return item.id;
  if (tool?.kind === 'task_reply') return item.replyTo;
}

/** Project only asynchronous work. The transcript already presents individual tool calls. */
export function recordedActivity(items: ThreadItem[]): RecordedActivity[] {
  const rows = new Map<string, RecordedActivity>();
  for (const item of items) {
    const event = item.toolEvent;
    if (!event) continue;
    const id = activityId(item);
    if (!id) continue;
    const reply = event.kind === 'task_reply' || event.kind === 'agent_result';
    const status = toolStates[event.state];
    const topic = item.topic ?? rows.get(id)?.topic;
    rows.set(id, {
      id,
      source: event.source,
      ...(topic ? { topic } : {}),
      ...(event.executionRoute ? { executionRoute: event.executionRoute } : {}),
      title: event.title ?? rows.get(id)?.title ?? toolDescription(event, ''),
      status: event.state === 'running' ? 'Last recorded as running' : status,
      target: threadItemTarget(item),
      result: reply && confirmedOutcomes.has(event.state),
    });
  }
  return [...rows.values()].reverse();
}
