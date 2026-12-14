import type { TranscriptEntry, TypedMessage } from '@ovh/core/contracts';
import { joinsVoiceContribution, voiceContributionId } from '@ovh/core/contracts';

export type Playback = 'unconfirmed' | 'interrupted';
export interface ThreadItem {
  id: string;
  role: 'user' | 'assistant' | 'agent';
  /** Set for agent entries. */
  source?: 'Agent request' | 'Task update' | 'Agent message' | 'Agent result';
  text: string;
  toolEvent?: TranscriptEntry['toolEvent'];
  replyTime?: string;
  time: string;
  /** Absent once all of it is known to have been played, and for the user's own words. */
  playback?: Playback;
  /** Some of it came over the stream after the history was read. */
  fresh: boolean;
  attachments?: NonNullable<TranscriptEntry['attachments']>;
  /** Why a typed message got no answer. */
  error?: string;
}
function playback(entry: TranscriptEntry): { playback?: Playback } {
  if (entry.role === 'user' || entry.toolEvent) return {};
  if (entry.hearing === 'interrupted') return { playback: 'interrupted' };
  return entry.hearing === 'uncertain' ? { playback: 'unconfirmed' } : {};
}
/** What an agent entry is: the runtime marks its own announcements. */
function source(entry: TranscriptEntry): NonNullable<ThreadItem['source']> {
  if (entry.kind === 'input_request') return 'Agent request';
  if (entry.kind === 'task_notice') return 'Task update';
  return entry.messageId ? 'Agent message' : 'Agent result';
}
function extras(entry: TranscriptEntry, typed: Record<string, TypedMessage>) {
  const message = entry.role === 'user' ? typed[entry.typedMessageId ?? ''] : undefined;
  const failed = message?.state === 'failed' || message?.state === 'interrupted';
  return {
    ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
    ...(failed ? { error: message.error ?? 'No answer' } : {}),
  };
}
function pendingAnswer(
  entry: TranscriptEntry,
  typed: Record<string, TypedMessage>,
  answered: Set<TranscriptEntry['typedMessageId']>,
): ThreadItem | undefined {
  const id = entry.typedMessageId;
  if (entry.role !== 'user' || !id || answered.has(id)) return;
  const message = typed[id];
  if (!message?.response) return;
  return {
    id,
    role: 'assistant',
    text: message.response,
    time: entry.time,
    fresh: false,
  };
}

function threadItem(
  entry: TranscriptEntry,
  fresh: boolean,
  typed: Record<string, TypedMessage>,
): ThreadItem {
  return {
    id:
      entry.role === 'assistant' && entry.typedMessageId
        ? entry.typedMessageId
        : String(entry.sequence),
    role: entry.role,
    ...(entry.toolEvent
      ? { toolEvent: entry.toolEvent }
      : entry.role === 'agent'
        ? { source: source(entry) }
        : {}),
    text: entry.text,
    ...(entry.toolEvent?.kind === 'task_reply' ? { replyTime: entry.time } : {}),
    time: entry.time,
    ...playback(entry),
    fresh,
    ...extras(entry, typed),
  };
}

type VoiceItem = { entry: TranscriptEntry; item: ThreadItem };
type ToolRow = { item: ThreadItem; startDetail: string };

function toolKey({ toolEvent, taskId }: TranscriptEntry): string | undefined {
  if (!toolEvent) return;
  const { kind, callId, tool } = toolEvent;
  if (kind === 'tool_call' || kind === 'tool_result' || kind === 'task_reply') return callId;
  if (kind === 'agent_result' || (kind === 'agent_call' && tool === 'agent_submit')) return taskId;
}

/** Match outcomes even when speech or other calls occurred in between. */
function mergeToolRow(
  rows: Map<string, ToolRow>,
  entry: TranscriptEntry,
  item: ThreadItem,
): boolean {
  const key = toolKey(entry);
  if (!key || !item.toolEvent) return false;
  const prior = rows.get(key);
  if (!prior) {
    item.id = key;
    const start = item.toolEvent.kind === 'tool_call' || item.toolEvent.kind === 'agent_call';
    rows.set(key, { item, startDetail: start ? (item.toolEvent.detail ?? '') : '' });
    return false;
  }
  const detail = [prior.startDetail, item.toolEvent.detail].filter(Boolean).join('\n\n');
  prior.item.toolEvent = { ...item.toolEvent, ...(detail ? { detail } : {}) };
  prior.item.text = item.text;
  if (item.replyTime) prior.item.replyTime = item.replyTime;
  prior.item.fresh ||= item.fresh;
  return true;
}

function voiceKey(entry: TranscriptEntry): string | undefined {
  const id = voiceContributionId(entry);
  if (id !== undefined) return JSON.stringify([entry.role, entry.providerGen, id]);
}

function appendFragment(item: ThreadItem, entry: TranscriptEntry, fresh: boolean): void {
  item.text += entry.text;
  item.fresh ||= fresh;
  if (item.playback === 'interrupted') return;
  // Every fragment must be confirmed before dropping the playback hint.
  Object.assign(item, playback(entry));
}

function visibleEntries(
  history: readonly TranscriptEntry[],
  live: Record<number, TranscriptEntry>,
  conversationId: string,
): TranscriptEntry[] {
  const bySequence = new Map<number, TranscriptEntry>();
  for (const entry of [...history, ...Object.values(live)])
    if (entry.conversationId === conversationId && entry.kind !== 'tool_delivery')
      bySequence.set(entry.sequence, entry);
  const entries = [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
  const representedTasks = new Set(
    entries
      .filter(
        ({ toolEvent }) => toolEvent?.kind === 'agent_call' || toolEvent?.kind === 'agent_result',
      )
      .map(({ taskId }) => taskId),
  );
  return entries.filter(
    ({ kind, taskId }) => kind !== 'task_notice' || !representedTasks.has(taskId),
  );
}

export function threadItems(
  history: readonly TranscriptEntry[],
  live: Record<number, TranscriptEntry>,
  conversationId: string,
  typed: Record<string, TypedMessage> = {},
): ThreadItem[] {
  const known = new Set(history.map((entry) => entry.sequence));
  const entries = visibleEntries(history, live, conversationId);
  const answered = new Set(
    entries.filter((entry) => entry.role === 'assistant').map((entry) => entry.typedMessageId),
  );
  const items: ThreadItem[] = [];
  const identified = new Map<string, ThreadItem>();
  const tools = new Map<string, ToolRow>();
  const recent = new Map<TranscriptEntry['role'], VoiceItem>();
  let previous: TranscriptEntry | undefined;
  for (const entry of entries) {
    const key = voiceKey(entry);
    const prior = recent.get(entry.role);
    const match = key
      ? identified.get(key)
      : prior && joinsVoiceContribution(prior.entry, entry, prior.entry === previous)
        ? prior.item
        : undefined;
    const fresh = !known.has(entry.sequence) && entry.origin !== 'typed';
    const item = match ?? threadItem(entry, fresh, typed);
    if (match) appendFragment(match, entry, fresh);
    else if (!mergeToolRow(tools, entry, item)) items.push(item);
    if (key) identified.set(key, item);
    if (entry.origin === 'voice') recent.set(entry.role, { entry, item });
    else recent.clear();
    const draft = pendingAnswer(entry, typed, answered);
    if (draft) items.push(draft);
    previous = entry;
  }
  // Provider fragments carry their own leading space.
  return items.map((item) => ({ ...item, text: item.text.trimStart() }));
}
