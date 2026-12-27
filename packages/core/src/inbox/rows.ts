import { InboxPreferences } from './preferences';
import { ReadState, type AcceptRetrieved, type ReadStateStorePort } from './read-state';
import { parseId, topicKey, voiceBlockText, voiceBlocks, voiceContributionId } from '../contracts';
import type {
  ArtifactId,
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
} from '../contracts';
import {
  artifactsQuery,
  noticesQuery,
  outcomes,
  outcomesQuery,
  questionsQuery,
  unreadTextsQuery,
} from './queries';
import type { InboxLookup as Lookup } from './queries';
export { inboxPageSize } from './queries';
import { transcriptInputId, transcriptProviderGen, transcriptUserVoice } from '../sqlite-schema';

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
  topic: string | null;
  period: 'sinceCallEnd' | 'earlier' | 'unclassified';
};
type MessageRow = Origin & {
  id: MessageId;
  state: Message['state'];
  taskId: TaskId | null;
  sourceRef: string | null;
  expiresAt: string | null;
  topic: string | null;
  context: string | null;
};
type QuestionRow = MessageRow & { kind: 'question' };
type ArtifactRow = Origin & {
  id: ArtifactId;
  revision: number;
  subject: string;
  topic: string | null;
};
type NoticeRow = MessageRow & {
  validity: NoticeValidity;
};

/** Query only source records and the indexed outcome entries. No conversation runtime is loaded. */
export class InboxRows {
  readonly preferences: InboxPreferences;
  readonly read: ReadState;

  constructor(
    private readonly db: DatabasePort,
    store: ReadStateStorePort,
    accept: AcceptRetrieved,
  ) {
    this.preferences = new InboxPreferences(db);
    this.read = new ReadState(
      db,
      store,
      (session, id) => this.outcomeRevision(session, id),
      accept,
    );
  }

  lastSequence(id: SessionId): number {
    return (
      this.db
        .query('SELECT coalesce(max(sequence),0) AS sequence FROM transcript WHERE session_id=?')
        .get(id) as { sequence: number }
    ).sequence;
  }
  /**
   * The caller's words since the last model turn before their newest input and after a cursor,
   * only when they are spoken and form one whole contribution. Typed input rejects the window.
   */
  voiceReply(id: SessionId, after: number): string | undefined {
    const newest = this.db
      .query(
        `SELECT max(sequence) AS sequence FROM transcript WHERE session_id=? AND sequence>?
        AND json_extract(value,'$.role')='user'`,
      )
      .get(id, after) as { sequence: number | null };
    if (newest.sequence === null) return;
    const turn = this.db
      .query(
        `SELECT coalesce(max(sequence),?) AS sequence FROM transcript WHERE session_id=?
        AND sequence>? AND sequence<? AND json_extract(value,'$.role')='assistant'`,
      )
      .get(after, id, after, newest.sequence) as { sequence: number };
    const rows = this.db
      .query(
        `SELECT sequence,value,${transcriptUserVoice} AS voice FROM transcript
        WHERE session_id=? AND sequence>? AND json_extract(value,'$.role')='user' ORDER BY sequence`,
      )
      .all(id, turn.sequence) as { sequence: number; value: string; voice: number }[];
    if (rows.some(({ voice }) => !voice)) return;
    const fragments = rows.map(({ sequence, value }) => ({
      ...(JSON.parse(value) as TranscriptEntry),
      sequence,
    }));
    const first = fragments[0]!;
    const contribution = voiceContributionId(first);
    if (contribution === undefined) return fragments.length === 1 ? first.text : undefined;
    // The cursor is the question selection. It must not cut off the start of the contribution.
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

  questions(input: Lookup): QuestionRow[] {
    const { sql, values } = questionsQuery(input);
    return this.db.query(sql).all(...values) as QuestionRow[];
  }

  artifacts(input: Lookup): ArtifactRow[] {
    const { sql, values } = artifactsQuery(input);
    return this.db.query(sql).all(...values) as ArtifactRow[];
  }

  unreadTexts(session: SessionId, limit: number, offset: number) {
    const { sql, values } = unreadTextsQuery(session, limit, offset);
    const rows = this.db.query(sql).all(...values) as {
      artifactId: ArtifactId;
      title: string;
      sender: string;
      topic: string | null;
    }[];
    return rows.map(({ topic, ...row }) => ({ ...row, ...(topic && { topic }) }));
  }

  notices(input: Lookup & { reader: 'model' | 'operator' }, topic?: string): NoticeRow[] {
    const spellings = topic === undefined ? undefined : this.spellings(topic);
    const { sql, values } = noticesQuery(input, spellings);
    return this.db.query(sql).all(...values) as NoticeRow[];
  }

  /** SQLite folds only ASCII letters, so the stored spellings of a topic are matched here. */
  private spellings(topic: string): string[] {
    const key = topicKey(topic);
    const rows = this.db
      .query(
        `SELECT DISTINCT json_extract(value,'$.data.topic') AS topic FROM records
        WHERE kind='msg' AND json_type(value,'$.data.topic')='text'`,
      )
      .all() as { topic: string }[];
    return rows.map((row) => row.topic).filter((stored) => topicKey(stored) === key);
  }

  markAllRead(input: Lookup): number {
    let total = 0;
    for (const query of [
      noticesQuery({ ...input, reader: 'operator' }, undefined, true),
      questionsQuery(input, true),
      outcomesQuery(input, true),
      artifactsQuery(input, true),
    ]) {
      total += this.read.chooseAll(query);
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
      artifact: count(artifactsQuery(input, true)),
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
