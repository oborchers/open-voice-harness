import { conversationId } from '../backend-contracts';
import { InputError, parseId, textPage } from '../contracts';
import type { Fetched, InboxReadInput, ToolExecutionContext } from '../contracts';
import { inboxPageSize, type InboxRows } from './rows';
import type { InboxDetailPort, ProjectInboxMessagesPort } from './ports';
import { readMessageData } from '../validation';
import { subject } from '../message';

type Question = ReturnType<InboxRows['questions']>[number];
type Outcome = ReturnType<InboxRows['outcomes']>[number];
type Notice = ReturnType<InboxRows['notices']>[number];
type Item = Question | Outcome | Notice;

function revision(item: Item) {
  return { id: item.id, revision: 'sequence' in item ? item.sequence : 0 };
}

function describe(item: Item) {
  const { id, sessionId, title, originCreatedAt, time, source } = item;
  const fields = {
    id,
    time,
    source,
    origin: { conversationId: conversationId(sessionId), title, createdAt: originCreatedAt },
  };
  if ('period' in item)
    return {
      ...fields,
      state: item.state,
      subject: item.subject,
      period: item.period,
      ...subject({ topic: item.topic }),
    };
  const message = {
    ...fields,
    sourceRef: item.sourceRef,
    expiresAt: item.expiresAt,
    ...subject(item),
  };
  return 'kind' in item
    ? { ...message, kind: item.kind, taskId: item.taskId }
    : { ...message, taskId: item.taskId, validity: item.validity };
}

export function inboxDetailText(
  store: InboxDetailPort,
  item: Pick<Item, 'id' | 'sessionId' | 'text'> | ReturnType<InboxRows['artifacts']>[number],
) {
  const remote = item.id.startsWith('call_') && store.remoteMcp.read(item.sessionId, item.id);
  const result = remote ? remote.data.remoteTask?.result : undefined;
  return result === undefined ? item.text : JSON.stringify(result);
}

function page(items: Item[], offset: number) {
  return {
    items: items.slice(0, inboxPageSize).map((item) => ({
      ...describe(item),
      preview: item.text,
    })),
    nextOffset: items.length > inboxPageSize ? offset + inboxPageSize : null,
  };
}

/** A read can select one reply target. It never writes to the source or copies its history. */
export class ProjectInbox {
  private selection?: { id: string; call: string; after: number };

  constructor(private readonly messages: ProjectInboxMessagesPort) {}

  read({ view, offset, id, topic, cursor }: InboxReadInput, context?: ToolExecutionContext) {
    const { store, clock } = this.messages.ports;
    const start = offset ?? 0;
    const asOf = clock.now();
    const lookup = this.lookup(
      id,
      asOf,
      id ? 0 : start,
      view === 'history' || view === 'notice_history' || (view === 'recap' && Boolean(id)),
    );
    if (view === 'shared_notices' || view === 'notice_history') {
      const items = store.inbox.notices({ ...lookup, reader: 'model' }, topic?.trim() || undefined);
      if (id) return this.detail(items[0], start, context?.fetched);
      this.markPage(context?.fetched, items);
      const listed = page(items, start);
      const described = listed.items.map((item) => ({ ...item, ...this.files(item.id) }));
      return { asOf, ...listed, items: described };
    }
    return this.recap(lookup, start, context, cursor);
  }

  private recap(
    lookup: ReturnType<ProjectInbox['lookup']>,
    start: number,
    context?: ToolExecutionContext,
    cursor?: InboxReadInput['cursor'],
  ) {
    const { store } = this.messages.ports;
    if (!lookup.id) return this.recapPage(lookup, start, cursor, context?.fetched);
    const item = store.inbox.questions(lookup)[0] ?? store.inbox.outcomes(lookup)[0];
    const detail = this.detail(item, start, context?.fetched);
    if (!item || !('kind' in item)) return detail;
    const details = readMessageData(store.record(item.id)?.data);
    if (context?.voiceCallId) this.select(item.id);
    return { ...detail, options: details?.options?.map((option) => ({ ...option })) ?? [] };
  }

  private recapPage(
    lookup: ReturnType<ProjectInbox['lookup']>,
    start: number,
    cursor?: InboxReadInput['cursor'],
    fetched?: Fetched,
  ) {
    const { inbox } = this.messages.ports.store;
    if (lookup.history) {
      const results = inbox.outcomes(lookup);
      const questions = inbox.questions(lookup);
      this.markPage(fetched, results, questions);
      return { asOf: lookup.now, results: page(results, start), questions: page(questions, start) };
    }
    const unread = { ...lookup, history: true, offset: 0, readState: 'unread' } as const;
    const counts = inbox.counts(unread);
    const resultsBefore = cursor?.resultsBefore ?? undefined;
    const questionsBefore = cursor?.questionsBefore;
    const results = inbox.outcomes({
      ...unread,
      ...(resultsBefore !== undefined && { before: resultsBefore }),
    });
    const questions = inbox.questions({
      ...unread,
      ...(questionsBefore && {
        before: { time: questionsBefore.time, id: parseId('msg', questionsBefore.id) },
      }),
    });
    const lastResult = results.slice(0, inboxPageSize).at(-1);
    const lastQuestion = questions.slice(0, inboxPageSize).at(-1);
    this.markPage(fetched, results, questions);
    return {
      asOf: lookup.now,
      total: counts.result.unread + counts.question.unread,
      results: { ...page(results, 0), nextOffset: null },
      questions: { ...page(questions, 0), nextOffset: null },
      nextCursor:
        results.length > inboxPageSize || questions.length > inboxPageSize
          ? {
              resultsBefore: lastResult?.sequence ?? resultsBefore ?? null,
              questionsBefore: lastQuestion
                ? { time: lastQuestion.time, id: lastQuestion.id }
                : (questionsBefore ?? null),
            }
          : null,
    };
  }

  private lookup(id: string | null, now: string, offset = 0, history = false) {
    const { sessionId: session, store } = this.messages.ports;
    return { id, now, offset, history, session, folder: store.session(session).folder };
  }

  private markPage(fetched: Fetched | undefined, ...pages: Item[][]) {
    const { store, sessionId } = this.messages.ports;
    const refs = pages.flatMap((items) => items.slice(0, inboxPageSize).map(revision));
    store.inbox.read.retrieved(sessionId, refs, this.messages.ports.clock.now(), 'inbox_tool');
    fetched?.('inbox_tool', refs);
  }

  private detail(item: Item | undefined, offset: number, fetched?: Fetched) {
    if (!item) return { available: false, error: 'Inbox source is unavailable for this view' };
    const { store, sessionId } = this.messages.ports;
    const value = inboxDetailText(store, item);
    const { text, end } = textPage(value, offset, 4000);
    store.inbox.read.retrieved(
      sessionId,
      [revision(item)],
      this.messages.ports.clock.now(),
      'inbox_tool',
    );
    fetched?.('inbox_tool', [revision(item)]);
    return {
      available: true,
      ...describe(item),
      ...this.files(item.id),
      text,
      nextOffset: end < value.length ? end : null,
    };
  }

  private files(id: string) {
    const files = readMessageData(this.messages.ports.store.record(id)?.data)?.files;
    return files && { files: files.map((file) => ({ ...file })) };
  }

  private select(id: string) {
    const { store, sessionId } = this.messages.ports;
    const call = store.voice.callId(sessionId);
    if (this.selection?.id === id && this.selection.call === call) return;
    this.selection = { id, call, after: store.inbox.lastSequence(sessionId) };
  }

  answer({ id, text }: { id: string; text: string }, context?: ToolExecutionContext) {
    const selected = this.selection;
    const { store, sessionId, clock } = this.messages.ports;
    if (
      !selected ||
      selected.id !== id ||
      selected.call !== store.voice.callId(sessionId) ||
      !context?.voiceCallId
    )
      throw new InputError(
        'Read the exact inbox question detail before returning the caller’s answer',
      );
    const spoken = store.inbox.voiceReply(sessionId, selected.after);
    if (!spoken || !spoken.trim() || spoken.trim() !== text.trim())
      throw new InputError('Use the complete new caller response as transcribed for this question');
    if (!store.inbox.questions(this.lookup(selected.id, clock.now()))[0])
      throw new InputError('Inbox question is no longer available');
    return this.messages.answer(selected.id, spoken);
  }
}
