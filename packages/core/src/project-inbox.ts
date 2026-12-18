import { acceptRetrievedMessages } from './message-read';
import { markInboxRead } from './model-inbox-read';
import { conversationId } from './backend-contracts';
import { InputError, parseId, textPage } from './contracts';
import type {
  InboxAnswerInput,
  InboxReadInput,
  RequestId,
  ToolExecutionContext,
} from './contracts';
import { inboxPageSize, type InboxRows } from './inbox-rows';
import type { InboxDetailPort, ProjectInboxMessagesPort } from './inbox-ports';
import { readMessageData } from './validation';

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
    return { ...fields, state: item.state, subject: item.subject, period: item.period };
  const message = { ...fields, sourceRef: item.sourceRef, expiresAt: item.expiresAt };
  return 'kind' in item
    ? { ...message, kind: item.kind, taskId: item.taskId }
    : { ...message, topic: item.topic, validity: item.validity };
}

export function inboxDetailText(store: InboxDetailPort, item: Item) {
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
  private selection?: { id: string; ref: RequestId; call: number; after: number };

  constructor(private readonly messages: ProjectInboxMessagesPort) {}

  read(
    { view, offset, id, topic, cursor, older_before }: InboxReadInput,
    context?: ToolExecutionContext,
  ) {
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
      const items = store.conversations.inbox.notices(
        { ...lookup, reader: 'model' },
        topic?.trim() || undefined,
      );
      if (id) return this.detail(items[0], start);
      this.markPage(items);
      return { asOf, ...page(items, start) };
    }
    return this.recap(lookup, start, context, cursor, older_before ?? undefined);
  }

  private recap(
    lookup: ReturnType<ProjectInbox['lookup']>,
    start: number,
    context?: ToolExecutionContext,
    cursor?: InboxReadInput['cursor'],
    olderBefore?: number,
  ) {
    const { store } = this.messages.ports;
    if (!lookup.id) return this.recapPage(lookup, start, cursor, olderBefore);
    const item =
      store.conversations.inbox.questions(lookup)[0] ??
      store.conversations.inbox.outcomes(lookup)[0];
    const detail = this.detail(item, start);
    if (!item || !('kind' in item)) return detail;
    const details = readMessageData(store.record(item.id)?.data);
    const answerRef = context?.voiceCallId ? this.select(item.id) : null;
    return {
      ...detail,
      options: details?.options?.map((option) => ({ ...option })) ?? [],
      answerRef,
    };
  }

  private recapPage(
    lookup: ReturnType<ProjectInbox['lookup']>,
    start: number,
    cursor?: InboxReadInput['cursor'],
    olderBefore?: number,
  ) {
    const { inbox } = this.messages.ports.store.conversations;
    if (lookup.history) {
      const results = inbox.outcomes(lookup);
      const questions = inbox.questions(lookup);
      this.markPage(results, questions);
      return { asOf: lookup.now, results: page(results, start), questions: page(questions, start) };
    }
    const unread = { ...lookup, history: true, offset: 0, readState: 'unread' } as const;
    const counts = inbox.counts(unread);
    const resultsBefore = cursor?.resultsBefore ?? olderBefore;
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
    this.markPage(results, questions);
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

  private markPage(...pages: Item[][]) {
    const { store, sessionId } = this.messages.ports;
    acceptRetrievedMessages(
      store,
      pages.flatMap((items) => items.slice(0, inboxPageSize).map(({ id }) => id)),
    );
    markInboxRead(
      store,
      sessionId,
      pages.flatMap((items) => items.slice(0, inboxPageSize).map(revision)),
    );
  }

  private detail(item: Item | undefined, offset: number) {
    if (!item) return { available: false, error: 'Inbox source is unavailable for this view' };
    const { store, sessionId } = this.messages.ports;
    const value = inboxDetailText(store, item);
    const { text, end } = textPage(value, offset, 4000);
    acceptRetrievedMessages(store, [item.id]);
    markInboxRead(store, sessionId, [revision(item)]);
    return {
      available: true,
      ...describe(item),
      text,
      nextOffset: end < value.length ? end : null,
    };
  }

  private select(id: string) {
    const { store, sessionId, ids } = this.messages.ports;
    if (
      this.selection?.id === id &&
      this.selection.call === store.voice.deliveryGeneration(sessionId)
    )
      return this.selection.ref;
    const ref = parseId('req', ids.next('req'));
    this.selection = {
      id,
      ref,
      call: store.voice.deliveryGeneration(sessionId),
      after: store.conversations.inbox.lastSequence(sessionId),
    };
    return ref;
  }

  answer({ answer_ref, answer }: InboxAnswerInput, context?: ToolExecutionContext) {
    const selected = this.selection;
    const { store, sessionId, clock } = this.messages.ports;
    if (
      !selected ||
      selected.ref !== answer_ref ||
      selected.call !== store.voice.deliveryGeneration(sessionId) ||
      !context?.voiceCallId
    )
      throw new InputError(
        'Read the exact inbox question detail before returning the caller’s answer',
      );
    const proof = context.userTranscript;
    const spoken =
      proof?.sessionId === sessionId &&
      store.conversations.inbox.voiceReply(
        sessionId,
        (proof.references ?? proof.entries)
          .filter(({ sequence }) => sequence > selected.after)
          .map(({ sequence }) => sequence),
      );
    if (!spoken || !spoken.trim() || spoken.trim() !== answer.trim())
      throw new InputError('Use the complete new caller response as transcribed for this question');
    if (!store.conversations.inbox.questions(this.lookup(selected.id, clock.now()))[0])
      throw new InputError('Inbox question is no longer available');
    return this.messages.answer(selected.id, spoken);
  }
}
