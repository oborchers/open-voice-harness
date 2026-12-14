import type { ThreadItem } from './thread';
import { fields, text } from './json';

export type ThreadRow = ThreadItem & { calls?: ThreadItem[] };
type ToolEvent = NonNullable<ThreadItem['toolEvent']>;

/** Place a round at its first start. Outcomes update the calls without starting a round. */
export function groupToolCalls(items: readonly ThreadItem[]): ThreadRow[] {
  const rows: ThreadRow[] = [];
  let active:
    | { roundId: string | undefined; providerGen: number | undefined; calls: ThreadItem[] }
    | undefined;
  for (const item of items) {
    if (!item.toolStart) {
      rows.push(item);
      if (!active?.roundId || !item.toolEvent) active = undefined;
      continue;
    }
    const roundId = item.toolEvent!.toolRoundId;
    const { providerGen } = item.toolStart;
    if (active && active.roundId === roundId && active.providerGen === providerGen) {
      active.calls.push(item);
    } else {
      const calls = [item];
      rows.push({ ...item, calls });
      active = { roundId, providerGen, calls };
    }
  }
  return rows;
}

function argumentsOf(detail: string) {
  try {
    const args = fields(JSON.parse(detail));
    return typeof args['name'] === 'string' && typeof args['arguments'] === 'string'
      ? fields(JSON.parse(args['arguments']))
      : args;
  } catch {
    return {};
  }
}

function identifier(value: unknown): string {
  const candidate = text(value);
  return /^[\w.-]{1,64}$/.test(candidate) ? candidate : '';
}

const descriptions: ReadonlyMap<string, readonly [string, string]> = new Map([
  ['mcp_list', ['List MCP servers', 'Listed MCP servers']],
  ['skills_list', ['List skills', 'Listed skills']],
  ['agent_list', ['List agents', 'Listed agents']],
]);

export function toolDescription(event: ToolEvent, detail: string): string {
  const args = argumentsOf(detail);
  const completed = event.state === 'completed' || event.state === 'waiting_reply';
  if (event.tool === 'ask_session') {
    const target = identifier(args['name']) || 'a session';
    return `${completed ? 'Asked' : 'Ask'} ${target} for a reply`;
  }
  if (event.tool === 'skill_load') {
    return skillDescription(identifier(args['name']), completed);
  }
  if (event.tool === 'agent_submit' || event.tool === 'agent_steer') {
    const action = event.tool === 'agent_submit' ? 'Assign a task to' : 'Send instructions to';
    return `${action} ${agentName(args['agent'], event.source)}`;
  }
  return (
    descriptions.get(event.tool)?.[completed ? 1 : 0] ??
    (event.displayName?.trim() || `Call ${event.tool}`)
  );
}

function skillDescription(skill: string, completed: boolean): string {
  return `${completed ? 'Loaded' : 'Load'} ${skill ? `skill ${skill}` : 'a skill'}`;
}

function agentName(argument: unknown, source: string | undefined): string {
  return identifier(argument ?? source) || 'an agent';
}

export const toolStates: Readonly<Record<ToolEvent['state'], string>> = {
  running: 'Running',
  waiting_reply: 'Waiting for reply',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  denied: 'Denied',
  unknown: 'Unknown',
  input_required: 'Needs input',
};

export function groupStatus(calls: readonly ThreadItem[]): string {
  const counts = new Map<ToolEvent['state'], number>();
  for (const call of calls) {
    const { state } = call.toolEvent!;
    if (state !== 'completed') counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const status = [...counts].map(([state, count]) => `${count} ${toolStates[state].toLowerCase()}`);
  const replies = calls.filter((call) => call.replyReceived).length;
  if (replies) status.push(replies === 1 ? 'reply received' : `${replies} replies received`);
  return status.join(' · ');
}
