import type { AgentSubagentActivity, AgentToolActivity, JsonValue } from '@ovh/core/contracts';
import { activityText } from './activity-text';
import { object, text } from './rpc';

const codexStates: { [key: string]: AgentSubagentActivity['status'] } = {
  pendingInit: 'pending',
  running: 'running',
  interrupted: 'cancelled',
  completed: 'completed',
  errored: 'failed',
  shutdown: 'cancelled',
  notFound: 'unknown',
};
/** Adapter evidence is pinned in docs/acp-acceptance.md. Never classify title alone. */
export function subagentUpdates(
  update: { [key: string]: JsonValue },
  call: AgentToolActivity,
): AgentSubagentActivity[] {
  const raw = object(update['rawInput']);
  const meta = object(object(update['_meta'])['claudeCode']);
  const name = text(update['name']) || text(meta['toolName']) || call.name;
  if (name === 'Agent' || name === 'Task') {
    call.isSubagent = true;
    if (typeof raw['run_in_background'] === 'boolean') call.background = raw['run_in_background'];
    return [
      {
        id: call.toolCallId,
        title: call.title,
        status:
          call.background && call.status === 'completed'
            ? 'running'
            : call.status === 'in_progress'
              ? 'running'
              : call.status,
      },
    ];
  }
  const activity = codexActivity(raw, call);
  if (activity.length) return activity;
  const states = object(raw['agentsStates']);
  if (typeof raw['senderThreadId'] !== 'string' || !Array.isArray(raw['receiverThreadIds']))
    return [];
  if (update['title'] === 'spawnAgent') call.isSubagent = true;
  return Object.entries(states)
    .slice(0, 32)
    .flatMap(([id, value]) => {
      if (!id || id.length > 200) return [];
      return [{ id, title: id, status: codexStates[text(object(value)['status'])] ?? 'unknown' }];
    });
}

function codexActivity(
  raw: { [key: string]: JsonValue },
  call: AgentToolActivity,
): AgentSubagentActivity[] {
  if (
    typeof raw['agentThreadId'] === 'string' &&
    raw['agentThreadId'].length <= 200 &&
    typeof raw['agentPath'] === 'string' &&
    raw['agentPath'] !== '/root'
  ) {
    const status = {
      started: 'running',
      interrupted: 'cancelled',
      completed: 'completed',
    } as const;
    const kind = text(raw['activityKind']);
    if (kind === 'started' || kind === 'interrupted' || kind === 'completed') {
      call.isSubagent = true;
      return [
        {
          id: raw['agentThreadId'],
          title: activityText(raw['agentPath']).slice(0, 240),
          status: status[kind],
        },
      ];
    }
  }
  return [];
}
