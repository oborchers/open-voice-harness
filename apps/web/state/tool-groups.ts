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
      active =
        roundId !== undefined || providerGen !== undefined
          ? { roundId, providerGen, calls }
          : undefined;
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

type Forms = readonly [prompt: string, progress: string, past: string];

const descriptions: ReadonlyMap<string, Forms> = new Map([
  ['mcp_list', ['List MCP servers', 'Listing MCP servers', 'Listed MCP servers']],
  ['skills_list', ['List skills', 'Listing skills', 'Listed skills']],
  ['agent_list', ['List agents', 'Listing agents', 'Listed agents']],
  ['ask_session', ['Ask', 'Asking', 'Asked']],
  ['skill_load', ['Load', 'Loading', 'Loaded']],
  ['agent_submit', ['Assign a task to', 'Assigning a task to', 'Assigned a task to']],
  ['agent_steer', ['Send instructions to', 'Sending instructions to', 'Sent instructions to']],
]);

const call: Forms = ['Call', 'Calling', 'Called'];

function descriptionForm(state: ToolEvent['state']): 0 | 1 | 2 {
  if (state === 'completed' || state === 'waiting_reply') return 2;
  return state === 'input_required' ? 0 : 1;
}

function displayTitle(value: string): string {
  const title = Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim());
  return title.length > 80 ? title.slice(0, 79).join('') + '…' : title.join('');
}

export function toolDescription(event: ToolEvent, detail: string): string {
  const forms = descriptions.get(event.tool);
  const form = descriptionForm(event.state);
  if (!forms) {
    return (
      displayTitle(event.displayName ?? '') || `${call[form]} ${identifier(event.tool) || 'a tool'}`
    );
  }
  return toolDescriptionWithArgument(event, detail, forms[form]);
}

function toolDescriptionWithArgument(event: ToolEvent, detail: string, action: string): string {
  const args = argumentsOf(detail);
  switch (event.tool) {
    case 'ask_session':
      return `${action} ${identifier(args['name']) || 'a session'} for a reply`;
    case 'skill_load': {
      const skill = identifier(args['name']);
      return `${action} ${skill ? `skill ${skill}` : 'a skill'}`;
    }
    case 'agent_submit':
    case 'agent_steer':
      return `${action} ${identifier(args['agent'] ?? event.source) || 'an agent'}`;
    default:
      return action;
  }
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
