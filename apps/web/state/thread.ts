import type { InboxVersion, TranscriptEntry, TypedMessage } from '@ovh/core/contracts';
import { transcriptItemId, voiceBlocks, voiceBlockText } from '@ovh/core/contracts';

export type Playback = 'unconfirmed' | 'interrupted';
export interface ThreadItem {
  id: string;
  /** The transcript position of the entry that opened it. */
  sequence?: number;
  role: 'user' | 'assistant' | 'agent';
  /** Set for agent entries. */
  source?: 'Agent request' | 'Task update' | 'Agent message' | 'Agent result';
  text: string;
  toolEvent?: TranscriptEntry['toolEvent'];
  toolStart?: { detail: string; providerGen?: number };
  replyReceived?: true;
  replyTo?: string;
  /** Set with a question, to tell whether it is still open. */
  requestId?: string;
  taskId?: string;
  remoteTask?: true;
  /** The inbox entry this row shows, at the version it shows. */
  inbox?: InboxVersion;
  time: string;
  /** Absent once all of it is known to have been played, and for the user's own words. */
  playback?: Playback;
  /** Some of it came over the stream after the history was read. */
  fresh: boolean;
  attachments?: NonNullable<TranscriptEntry['attachments']>;
  /** Set with a message from outside the runtime. */
  sender?: string;
  /** What the sender says the message is about, and where that stands. */
  topic?: string;
  context?: string;
  /** The text model stopped at its output limit. */
  outputLimited?: true;
  /** Why a typed message got no answer. */
  error?: string;
}

export function threadItemTarget(item: Pick<ThreadItem, 'id' | 'toolEvent' | 'replyTo'>): string {
  if (!item.toolEvent) return `transcript-${item.id}`;
  const prefix = item.toolEvent.kind === 'task_reply' || item.replyTo ? 'result' : 'tool';
  return `${prefix}-${item.id}`;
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
/** A result counts with the entry that ended it, a message of another sender has one version. */
function inboxVersion({
  toolEvent,
  taskId,
  messageId,
  sender,
  sequence,
}: TranscriptEntry): InboxVersion | undefined {
  const ended = ['completed', 'failed', 'cancelled', 'unknown'];
  if (
    toolEvent?.kind === 'agent_result' ||
    (toolEvent?.kind === 'task_reply' && ended.includes(toolEvent.state))
  ) {
    const id = (taskId ?? toolEvent.callId) as InboxVersion['id'] | undefined;
    return id ? { id, readRevision: sequence } : undefined;
  }
  return messageId && sender ? { id: messageId, readRevision: 0 } : undefined;
}
function about({ topic, context }: TranscriptEntry) {
  return { ...(topic ? { topic } : {}), ...(context ? { context } : {}) };
}
function extras(entry: TranscriptEntry, typed: Record<string, TypedMessage>) {
  const message = typed[entry.typedMessageId ?? ''];
  const failed = message?.state === 'failed' || message?.state === 'interrupted';
  return {
    ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
    ...(entry.sender ? { sender: entry.sender } : {}),
    ...about(entry),
    ...(entry.role === 'assistant' && message?.finish === 'limit'
      ? { outputLimited: true as const }
      : {}),
    ...(entry.role === 'user' && failed && message.finish !== 'limit'
      ? { error: message.error ?? 'No answer' }
      : {}),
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
  if (!message || (!message.response && message.finish !== 'limit')) return;
  return {
    id,
    role: 'assistant',
    text: message.response ?? '',
    ...(message.finish === 'limit' ? { outputLimited: true as const } : {}),
    time: entry.time,
    fresh: false,
  };
}

function threadItem(
  entry: TranscriptEntry,
  fresh: boolean,
  typed: Record<string, TypedMessage>,
): ThreadItem {
  const inbox = inboxVersion(entry);
  return {
    ...(inbox ? { inbox } : {}),
    id: transcriptItemId(entry),
    sequence: entry.sequence,
    role: entry.role,
    ...(entry.taskId ? { taskId: entry.taskId } : {}),
    ...(entry.requestId ? { requestId: entry.requestId } : {}),
    ...(entry.toolEvent?.state === 'waiting_reply' ? { remoteTask: true } : {}),
    ...(entry.toolEvent
      ? { toolEvent: taskExecution(entry, entry.toolEvent) }
      : entry.role === 'agent'
        ? { source: source(entry) }
        : {}),
    text: entry.text,
    time: entry.time,
    ...playback(entry),
    fresh,
    ...extras(entry, typed),
  };
}

function taskExecution(
  entry: TranscriptEntry,
  event: NonNullable<TranscriptEntry['toolEvent']>,
): NonNullable<TranscriptEntry['toolEvent']> {
  return entry.taskId && (event.kind === 'agent_result' || event.kind === 'agent_call')
    ? { ...event, executionRoute: event.executionRoute ?? 'unknown' }
    : event;
}

type ToolRow = { item: ThreadItem; startDetail: string };

function toolKey({ toolEvent, taskId }: TranscriptEntry): string | undefined {
  if (!toolEvent) return;
  const { kind, callId, tool } = toolEvent;
  if (callId) return callId;
  if (kind === 'agent_result' || (kind === 'agent_call' && tool === 'agent_submit')) return taskId;
}

function updateReply(item: ThreadItem, call: ThreadItem | undefined): void {
  if (!call?.toolEvent || !item.toolEvent) return;
  call.toolEvent = { ...call.toolEvent, state: item.toolEvent.state };
  if (item.toolEvent.state === 'completed') call.replyReceived = true;
  item.replyTo = call.id;
}

function startToolRow(item: ThreadItem, entry: TranscriptEntry, key: string | undefined): ToolRow {
  if (key) item.id = key;
  const event = item.toolEvent!;
  const start = event.kind === 'tool_call' || event.kind === 'agent_call';
  const startDetail = start ? (event.detail ?? '') : '';
  if (start)
    item.toolStart = {
      detail: startDetail,
      ...(entry.providerGen === undefined ? {} : { providerGen: entry.providerGen }),
    };
  return { item, startDetail };
}

function mergeToolOutcome(prior: ToolRow, item: ThreadItem): void {
  const previous = prior.item.toolEvent!;
  const next = item.toolEvent!;
  // The row now shows this result, so it stands for the newer version.
  if (item.inbox) prior.item.inbox = item.inbox;
  if (item.attachments)
    prior.item.attachments = [...(prior.item.attachments ?? []), ...item.attachments];
  // The submit receipt reports acceptance. The agent result reports the task outcome.
  if (
    previous.kind === 'agent_call' &&
    previous.tool === 'agent_submit' &&
    next.kind === 'tool_result' &&
    next.state === 'completed'
  )
    return;
  const detail = [prior.startDetail, next.kind === 'agent_call' ? undefined : next.detail]
    .filter(Boolean)
    .join('\n\n');
  prior.item.toolEvent = { ...previous, ...next, ...(detail ? { detail } : {}) };
  prior.item.text = item.text;
  prior.item.fresh ||= item.fresh;
}

/** Match outcomes even when speech or other calls occurred in between. */
function mergeToolRow(
  rows: Map<string, ToolRow>,
  entry: TranscriptEntry,
  item: ThreadItem,
): boolean {
  const event = item.toolEvent;
  if (!event) return false;
  const key = toolKey(entry);
  const prior = key ? rows.get(key) : undefined;
  if (event.kind === 'task_reply' || (event.kind === 'agent_result' && prior?.item.id !== key)) {
    updateReply(item, prior?.item);
    return false;
  }
  if (!prior) {
    const row = startToolRow(item, entry, key);
    if (key) rows.set(key, row);
    return false;
  }
  if (event.kind === 'agent_call' && event.tool === 'agent_submit' && entry.taskId) {
    rows.set(entry.taskId, prior);
    prior.item.taskId = entry.taskId;
  }
  if (item.remoteTask) prior.item.remoteTask = true;
  mergeToolOutcome(prior, item);
  return true;
}

function speech(item: ThreadItem, fragments: TranscriptEntry[], known: Set<number>): void {
  item.text = voiceBlockText(fragments);
  const attachments = fragments.flatMap((entry) => entry.attachments ?? []);
  if (attachments.length) item.attachments = attachments;
  item.fresh = fragments.some(({ sequence }) => !known.has(sequence));
  for (const entry of fragments) {
    if (item.playback === 'interrupted') break;
    // Every fragment must be confirmed before dropping the playback hint.
    Object.assign(item, playback(entry));
  }
}

/** An entry whose content was deleted. No older copy of it may show again. */
export const isRemoval = ({ toolDelivery, toolEvent }: TranscriptEntry): boolean =>
  !!toolDelivery || !!toolEvent?.artifactDeleted;

function visibleEntries(
  history: readonly TranscriptEntry[],
  live: Record<number, TranscriptEntry>,
  conversationId: string,
): TranscriptEntry[] {
  const bySequence = new Map<number, TranscriptEntry>();
  const removed = new Set<number>();
  for (const entry of [...history, ...Object.values(live)]) {
    if (entry.conversationId !== conversationId || removed.has(entry.sequence)) continue;
    if (isRemoval(entry)) removed.add(entry.sequence);
    if (entry.toolDelivery) {
      bySequence.delete(entry.sequence);
      continue;
    }
    const attachments = entry.attachments ?? bySequence.get(entry.sequence)?.attachments;
    bySequence.set(entry.sequence, attachments ? { ...entry, attachments } : entry);
  }
  const entries = [...bySequence.values()].sort((a, b) => a.sequence - b.sequence);
  const representedTasks = new Set(
    entries
      .filter(
        ({ toolEvent }) => toolEvent?.kind === 'agent_call' || toolEvent?.kind === 'agent_result',
      )
      .map(({ taskId }) => taskId),
  );
  return entries.filter(
    ({ kind, taskId, attachments }) =>
      kind !== 'task_notice' || !representedTasks.has(taskId) || !!attachments?.length,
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
  const blocks = voiceBlocks(entries);
  const shown = new Set<TranscriptEntry[]>();
  const tools = new Map<string, ToolRow>();
  for (const entry of entries) {
    const fragments = blocks.get(entry.sequence);
    if (fragments && shown.has(fragments)) continue;
    const fresh = !known.has(entry.sequence) && entry.origin !== 'typed';
    const item = threadItem(entry, fresh, typed);
    if (fragments) {
      speech(item, fragments, known);
      shown.add(fragments);
    }
    if (!mergeToolRow(tools, entry, item)) items.push(item);
    const draft = pendingAnswer(entry, typed, answered);
    if (draft) items.push(draft);
  }
  return items;
}
