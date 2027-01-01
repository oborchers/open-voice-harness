import type { ThreadItem } from './thread';
import { fields, text } from './json';

export type ThreadRow = ThreadItem & { calls?: ThreadItem[] };
type ToolEvent = NonNullable<ThreadItem['toolEvent']>;

/** Group adjacent calls after their outcomes have been folded into the start rows. */
export function groupToolCalls(items: readonly ThreadItem[]): ThreadRow[] {
  const rows: ThreadRow[] = [];
  let active: { providerGen: number | undefined; calls: ThreadItem[] } | undefined;
  for (const item of items) {
    // A call that opened a text shows as its own card, and a loaded skill as its own row.
    if (!item.toolStart || item.toolEvent?.artifactId || loadsSkill(item.toolEvent!)) {
      // Its row still reads the arguments of its own start.
      rows.push(item.toolStart ? { ...item, calls: [item] } : item);
      active = undefined;
      continue;
    }
    const { providerGen } = item.toolStart;
    if (
      active &&
      (providerGen === undefined ||
        active.providerGen === undefined ||
        active.providerGen === providerGen)
    ) {
      active.calls.push(item);
      active.providerGen ??= providerGen;
    } else {
      const calls = [item];
      rows.push({ ...item, calls });
      active = { providerGen, calls };
    }
  }
  return rows;
}

/** A call of `skill_load`, or one that the server matched to a listed skill. */
export function loadsSkill(event: ToolEvent): boolean {
  return event.tool === 'skill_load' || !!event.skill;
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
  ['mcp_discover', ['Search tools', 'Searching tools', 'Searched tools']],
  ['skills_list', ['List skills', 'Listing skills', 'Listed skills']],
  ['artifact', ['Update the shown text', 'Updating the shown text', 'Updated the shown text']],
  ['agent_list', ['List agents', 'Listing agents', 'Listed agents']],
  [
    'recall',
    [
      'Search earlier conversations',
      'Searching earlier conversations',
      'Searched earlier conversations',
    ],
  ],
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

function skillDescription(event: ToolEvent, detail: string): string {
  const name =
    displayTitle(event.skill?.name ?? '') || identifier(argumentsOf(detail)['name']) || '';
  const skill = name ? `skill ${name}` : 'a skill';
  if (event.state === 'failed') return `Couldn’t load ${skill}`;
  if (event.state === 'completed') return `Loaded ${skill}`;
  return `${event.state === 'running' ? 'Loading' : 'Load'} ${skill}`;
}

export function toolDescription(event: ToolEvent, detail: string): string {
  if (loadsSkill(event)) return skillDescription(event, detail);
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
