import { voiceBlockText, voiceBlocks, voiceContributionId } from './contracts';
import type {
  Attempt,
  CallId,
  DatabasePort,
  Message,
  MessageId,
  NoticeValidity,
  SessionId,
  TaskId,
  TranscriptEntry,
} from './contracts';
import { noticeReadAccess } from './message-access';
import { transcriptInputId, transcriptProviderGen, transcriptUserVoice } from './sqlite-schema';

type Lookup = {
  folder: string;
  session: SessionId | null;
  id: string | null;
  offset: number;
  now: string;
  history: boolean;
  before?: { id: MessageId; time: string } | number;
  includeHidden?: true;
};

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

const scope = 's.folder=?1 AND s.id IS NOT ?2';
const matchId = '(?3 IS NULL OR r.id=?3)';
const origin =
  "r.id,s.id AS sessionId,coalesce(nullif(substr(c.title,1,160),''),'New conversation') AS title,c.created_at AS originCreatedAt";
const page = 'LIMIT ?6 OFFSET ?5';
const olderMessage = (input: Lookup) => (input.before ? '(time,r.id)<(?7,?8)' : '?8 IS NULL');
const visibleNotice = 'NOT EXISTS (SELECT 1 FROM inbox_hidden_notices h WHERE h.message_id=r.id)';
const quote = (column: string) =>
  `CASE WHEN ?3 IS NULL THEN substr(${column},1,160) ELSE ${column} END`;
const outcomes = `json_extract(t.value,'$.toolEvent.kind')='agent_result'
  OR (json_extract(t.value,'$.toolEvent.kind')='task_reply'
      AND json_extract(t.value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'))`;
const callEnd = "json_extract(v.value,'$.lastCallEnd.sequence')";
const details = (field: string) => `json_extract(r.value,'$.data.${field}')`;
const explicitGrant = `EXISTS (SELECT 1 FROM standalone_message_grants g
  WHERE g.principal=${details('principal')} AND g.session_id=s.id)`;
const messages = `${origin},r.state,${details('taskId')} AS taskId,substr(${details('sender')},1,160) AS source,
  ${details('sourceRef')} AS sourceRef,${details('createdAt')} AS time,
  ${details('expiresAt')} AS expiresAt,${quote(details('text'))} AS text`;
const readQuestions = `FROM sessions s JOIN conversations c ON c.session_id=s.id
  JOIN records r INDEXED BY records_inbox_questions ON r.session_id=s.id
  WHERE ${scope} AND ${matchId} AND r.kind='msg'`;
export const inboxPageSize = 5;

function messageBefore(input: Lookup) {
  const before = typeof input.before === 'object' ? input.before : undefined;
  return [before?.time ?? null, before?.id ?? null] as const;
}

/** Query only source records and the indexed outcome entries. No conversation runtime is loaded. */
export class InboxRows {
  constructor(private readonly db: DatabasePort) {}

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

  outcomes(input: Lookup): OutcomeRow[] {
    return this.db
      .query(
        `WITH latest AS (
        SELECT s.id AS session_id, max(t.sequence) AS sequence,
          coalesce(json_extract(t.value,'$.taskId'),json_extract(t.value,'$.toolEvent.callId')) AS outcome_id
        FROM sessions s JOIN transcript t INDEXED BY transcript_inbox_outcomes ON t.session_id=s.id
        WHERE ${scope} AND (${outcomes})
        GROUP BY s.id,outcome_id
      )
      SELECT ${origin},t.sequence,json_extract(t.value,'$.time') AS time,
        substr(json_extract(t.value,'$.toolEvent.source'),1,160) AS source,
        substr(coalesce(json_extract(t.value,'$.toolEvent.title'),
          json_extract(t.value,'$.toolEvent.tool')),1,160) AS subject,
        json_extract(t.value,'$.toolEvent.state') AS state,
        CASE WHEN ${callEnd} IS NULL THEN 'unclassified'
             WHEN t.sequence>${callEnd} THEN 'sinceCallEnd' ELSE 'earlier' END AS period,
        ${quote("json_extract(t.value,'$.text')")} AS text
      FROM latest JOIN transcript t ON t.sequence=latest.sequence
      JOIN records r ON r.id=latest.outcome_id AND r.session_id=latest.session_id
      JOIN sessions s ON s.id=latest.session_id
      JOIN conversations c ON c.session_id=s.id
      LEFT JOIN voice_state v ON v.session_id=s.id
      WHERE ${matchId} AND (?7 IS NULL OR t.sequence<?7) AND (?4 OR ${callEnd} IS NULL OR t.sequence>${callEnd})
        AND (CASE r.kind
          WHEN 'task' THEN r.state
          WHEN 'call' THEN CASE WHEN ${details('remoteTask.taskId')} IS NOT NULL
            AND json_type(r.value,'$.data.taskId') IS NULL THEN ${details('remoteTask.state')} END
          END)=json_extract(t.value,'$.toolEvent.state')
      ORDER BY t.sequence DESC ${page}`,
      )
      .all(
        input.folder,
        input.session,
        input.id,
        Number(input.history),
        input.offset,
        inboxPageSize + 1,
        typeof input.before === 'number' ? input.before : null,
      ) as OutcomeRow[];
  }

  questions(input: Lookup): QuestionRow[] {
    return this.db
      .query(
        `SELECT ${messages},'question' AS kind
      ${readQuestions} AND ${details('type')}='ask'
        AND r.state NOT IN ('answered','expired','withdrawn','superseded')
        AND ${details('callEnded')} IS NULL AND (${details('expiresAt')} IS NULL OR ${details('expiresAt')}>?4)
        AND EXISTS (SELECT 1 FROM records req
          WHERE req.id=${details('requestId')} AND req.session_id=s.id AND req.state='open'
            AND json_extract(req.value,'$.data.input.details.messageId')=r.id
            AND json_extract(req.value,'$.data.input.kind')='input'
            AND json_type(req.value,'$.data.input.approval') IS NULL)
        AND (?2 IS NULL OR CASE WHEN ${details('standalone')}=1 THEN ${explicitGrant}
          ELSE EXISTS (SELECT 1 FROM records task
            WHERE task.id=${details('taskId')} AND task.kind='task' AND task.session_id=s.id) END)
        AND ${olderMessage(input)}
      ORDER BY time DESC,r.id DESC ${page}`,
      )
      .all(
        input.folder,
        input.session,
        input.id,
        input.now,
        input.offset,
        inboxPageSize + 1,
        ...messageBefore(input),
      ) as QuestionRow[];
  }

  notices(input: Lookup & { reader: 'model' | 'operator' }, topic?: string): NoticeRow[] {
    // Reader authority is independent of the optional topic filter.
    const indexed =
      topic === undefined ? 'INDEXED BY records_inbox_time' : 'INDEXED BY records_inbox_notices';
    const match = input.id === null ? '?3 IS NULL' : 'r.id=?3';
    const visible =
      input.reader === 'model'
        ? noticeReadAccess(details('principal'), 's.id', '?4')
        : input.includeHidden
          ? '1'
          : visibleNotice;
    const filter =
      topic === undefined
        ? '?9 IS NULL'
        : `json_type(r.value,'$.data.sharedTopic')='text'
      AND lower(${details('sharedTopic')})=lower(?9)`;
    return this.db
      .query(
        `SELECT ${messages},${details('sharedTopic')} AS topic,
        CASE WHEN ${details('noticeInvalidation.reason')} IS NOT NULL THEN ${details('noticeInvalidation.reason')}
          WHEN r.state IN ('expired','withdrawn','superseded') THEN r.state
          WHEN ${details('callEnded')}=1 OR ${details('expiresAt')}<=?4 THEN 'expired'
          ELSE 'current' END AS validity
      FROM records r ${indexed}
      CROSS JOIN sessions s ON s.id=r.session_id
      CROSS JOIN conversations c ON c.session_id=s.id
      WHERE ${scope} AND ${match} AND r.kind='msg'
        AND ${details('type')}='notify' AND ${details('principal')} IS NOT 'runtime'
        AND ${visible} AND ${filter} AND ${olderMessage(input)}
        AND (?10 OR validity='current')
      ORDER BY time DESC,r.id DESC ${page}`,
      )
      .all(
        input.folder,
        input.session,
        input.id,
        input.now,
        input.offset,
        inboxPageSize + 1,
        ...messageBefore(input),
        topic ?? null,
        Number(input.history),
      ) as NoticeRow[];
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
