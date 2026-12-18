import { InboxPreferences } from './inbox-preferences';
import { parseId, voiceBlockText, voiceBlocks, voiceContributionId } from './contracts';
import type {
  Attempt,
  CallId,
  DatabasePort,
  Message,
  MessageId,
  MessageView,
  NoticeValidity,
  SessionId,
  TaskId,
  TranscriptEntry,
} from './contracts';
import { outcomesQuery, questionsQuery, noticesQuery, outcomes } from './inbox-queries';
import type { InboxLookup as Lookup } from './inbox-queries';
export { inboxPageSize } from './inbox-queries';
import { transcriptInputId, transcriptProviderGen, transcriptUserVoice } from './sqlite-schema';

type Origin = {
  sessionId: SessionId;
  title: string;
  originCreatedAt: string;
  time: string;
  text: string;
  source: string | null;
};
type OutcomeRow = Origin & {
  id: TaskId | CallId;
  sequence: number;
  state: 'completed' | 'failed' | 'cancelled' | 'unknown';
  subject: string;
  period: 'sinceCallEnd' | 'earlier' | 'unclassified';
};
type MessageRow = Origin & {
  id: MessageId;
  state: Message['state'];
  taskId: TaskId | null;
  sourceRef: string | null;
  expiresAt: string | null;
};
type QuestionRow = MessageRow & { kind: 'question' };
type NoticeRow = MessageRow & {
  topic: string | null;
  validity: NoticeValidity;
};

/** Query only source records and the indexed outcome entries. No conversation runtime is loaded. */
export class InboxRows {
  readonly preferences: InboxPreferences;

  constructor(private readonly db: DatabasePort) {
    this.preferences = new InboxPreferences(db);
  }

  lastSequence(id: SessionId): number {
    return (
      this.db
        .query('SELECT coalesce(max(sequence),0) AS sequence FROM transcript WHERE session_id=?')
        .get(id) as { sequence: number }
    ).sequence;
  }
  voiceReply(id: SessionId, sequences: number[]): string | undefined {
    if (!sequences.length) return;
    const rows = this.db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=? AND ${transcriptUserVoice}
        AND sequence IN (SELECT value FROM json_each(?)) ORDER BY sequence`,
      )
      .all(id, JSON.stringify(sequences)) as { sequence: number; value: string }[];
    if (rows.length !== sequences.length) return;
    const fragments = rows.map(({ sequence, value }) => ({
      ...(JSON.parse(value) as TranscriptEntry),
      sequence,
    }));
    const first = fragments[0]!;
    const contribution = voiceContributionId(first);
    if (contribution === undefined) return fragments.length === 1 ? first.text : undefined;
    // The proof window can start at question selection or at an assistant turn.
    // In either case it must not cut off the start of the caller's contribution.
    if (
      this.db
        .query(
          `SELECT 1 FROM transcript WHERE session_id=? AND ${transcriptUserVoice}
        AND ${transcriptProviderGen} IS ? AND ${transcriptInputId}=? AND sequence<? LIMIT 1`,
        )
        .get(id, first.providerGen ?? null, contribution, first.sequence)
    )
      return;
    const block = voiceBlocks(fragments).get(first.sequence);
    if (block?.length === fragments.length) return voiceBlockText(block);
  }

  outcomeRevision(session: SessionId, id: TaskId | CallId, message?: MessageId) {
    // A task notice snapshots the task before this message's transcript entry. A tool
    // reply is itself the outcome. Both links survive retries and newer revisions.
    const filter = !message
      ? ''
      : id.startsWith('task_')
        ? `AND t.sequence < (SELECT sequence FROM transcript
          WHERE session_id=t.session_id AND json_extract(value,'$.messageId')=? LIMIT 1)`
        : "AND json_extract(t.value,'$.messageId')=?";
    const row = this.db
      .query(
        `SELECT max(t.sequence) AS revision FROM transcript t INDEXED BY transcript_inbox_outcomes
        JOIN records r ON r.id=coalesce(json_extract(t.value,'$.taskId'),
          json_extract(t.value,'$.toolEvent.callId')) AND r.session_id=t.session_id
        WHERE t.session_id=? AND r.id=? AND (${outcomes}) ${filter}`,
      )
      .get(session, id, ...(message ? [message] : [])) as { revision: number | null };
    return row.revision === null ? undefined : { id, revision: row.revision };
  }

  deliveryRead({ message, details }: MessageView) {
    if (details.principal !== 'runtime') return { id: message.id, revision: 0 };
    const origin = details.originId;
    if (origin?.startsWith('task_') || origin?.startsWith('call_')) {
      const id = parseId(origin.startsWith('task_') ? 'task' : 'call', origin);
      return this.outcomeRevision(message.sessionId, id, message.id);
    }
  }

  outcomes(input: Lookup): OutcomeRow[] {
    const { sql, values } = outcomesQuery(input);
    return this.db.query(sql).all(...values) as OutcomeRow[];
  }

  olderUnread({ before, ...input }: Lookup) {
    const lookup = {
      ...input,
      offset: 0,
      history: true,
      olderOnly: true,
      readState: 'unread',
    } as const;
    const query = outcomesQuery(lookup, true);
    return {
      items: this.outcomes({ ...lookup, ...(before !== undefined && { before }) }),
      total: this.preferences.count(query, 'unread'),
    };
  }

  questions(input: Lookup): QuestionRow[] {
    const { sql, values } = questionsQuery(input);
    return this.db.query(sql).all(...values) as QuestionRow[];
  }

  notices(input: Lookup & { reader: 'model' | 'operator' }, topic?: string): NoticeRow[] {
    const { sql, values } = noticesQuery(input, topic);
    return this.db.query(sql).all(...values) as NoticeRow[];
  }

  markAllRead(input: Lookup): number {
    let total = 0;
    for (const query of [
      noticesQuery({ ...input, reader: 'operator' }, undefined, true),
      questionsQuery(input, true),
      outcomesQuery(input, true),
    ]) {
      total += this.preferences.markAllRead(query);
    }
    return total;
  }

  /** Counts per category with the same predicate the filtered pages use. */
  counts(input: Lookup) {
    const count = (query: Parameters<InboxPreferences['count']>[0]) => ({
      unread: this.preferences.count(query, 'unread'),
      read: this.preferences.count(query, 'read'),
    });
    return {
      notice: count(noticesQuery({ ...input, reader: 'operator' }, undefined, true)),
      question: count(questionsQuery(input, true)),
      result: count(outcomesQuery(input, true)),
    };
  }

  hideNotice(id: MessageId): void {
    this.db.query('INSERT OR IGNORE INTO inbox_hidden_notices(message_id) VALUES(?)').run(id);
  }

  deliveryAttempt(session: SessionId, id: MessageId): Attempt | undefined {
    const row = this.db
      .query(
        `SELECT value FROM records INDEXED BY records_message_attempts
        WHERE session_id=? AND kind='att' AND json_extract(value,'$.data.messageId')=?
        ORDER BY json_extract(value,'$.data.createdAt') DESC,id DESC LIMIT 1`,
      )
      .get(session, id) as { value: string } | null;
    return row ? (JSON.parse(row.value) as Attempt) : undefined;
  }

  messageSequence(session: SessionId, id: MessageId): number | undefined {
    const row = this.db
      .query(
        `SELECT sequence FROM transcript
        WHERE session_id=? AND json_extract(value,'$.messageId')=? ORDER BY sequence DESC LIMIT 1`,
      )
      .get(session, id) as { sequence: number } | null;
    return row?.sequence;
  }
}
