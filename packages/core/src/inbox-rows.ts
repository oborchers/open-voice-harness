import { voiceBlockText, voiceBlocks, voiceContributionId } from './contracts';
import type { DatabasePort, SessionId, TranscriptEntry } from './contracts';
import { transcriptInputId, transcriptProviderGen, transcriptUserVoice } from './sqlite-schema';

type Lookup = {
  folder: string;
  session: SessionId;
  id: string | null;
  offset: number;
  now: string;
  history: boolean;
};

type Origin = {
  id: string;
  sessionId: SessionId;
  title: string;
  originCreatedAt: string;
  time: string;
  text: string;
  source: string;
};
type OutcomeRow = Origin & {
  state: 'completed' | 'failed' | 'cancelled' | 'unknown';
  subject: string;
  period: 'sinceCallEnd' | 'earlier' | 'unclassified';
};
type MessageRow = Origin & {
  sourceRef: string | null;
  expiresAt: string | null;
};
type QuestionRow = MessageRow & { kind: 'question'; taskId: string | null };
type NoticeRow = MessageRow & {
  topic: string;
  validity: 'current' | 'expired' | 'withdrawn' | 'superseded';
};

const otherConversations = 's.folder=?1 AND s.id<>?2';
const matchId = '(?3 IS NULL OR r.id=?3)';
const origin =
  "r.id,s.id AS sessionId,coalesce(nullif(substr(c.title,1,160),''),'New conversation') AS title,c.created_at AS originCreatedAt";
const page = 'LIMIT ?6 OFFSET ?5';
const quote = (column: string) =>
  `CASE WHEN ?3 IS NULL THEN substr(${column},1,160) ELSE ${column} END`;
const outcomes = `json_extract(t.value,'$.toolEvent.kind')='agent_result'
  OR (json_extract(t.value,'$.toolEvent.kind')='task_reply'
      AND json_extract(t.value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'))`;
const callEnd = "json_extract(v.value,'$.lastCallEnd.sequence')";
const details = (field: string) => `json_extract(r.value,'$.data.${field}')`;
const explicitGrant = `EXISTS (SELECT 1 FROM standalone_message_grants g
  WHERE g.principal=${details('principal')} AND g.session_id=s.id)`;
const messages = `${origin},substr(${details('sender')},1,160) AS source,
  ${details('sourceRef')} AS sourceRef,${details('createdAt')} AS time,
  ${details('expiresAt')} AS expiresAt,${quote(details('text'))} AS text`;
const readQuestions = `FROM sessions s JOIN conversations c ON c.session_id=s.id
  JOIN records r INDEXED BY records_inbox_questions ON r.session_id=s.id
  WHERE ${otherConversations} AND ${matchId} AND r.kind='msg'`;
export const inboxPageSize = 5;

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
        WHERE ${otherConversations} AND (${outcomes})
        GROUP BY s.id,outcome_id
      )
      SELECT ${origin},json_extract(t.value,'$.time') AS time,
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
      WHERE ${matchId} AND (?4 OR ${callEnd} IS NULL OR t.sequence>${callEnd})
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
      ) as OutcomeRow[];
  }

  questions(input: Lookup): QuestionRow[] {
    return this.db
      .query(
        `SELECT ${messages},'question' AS kind,${details('taskId')} AS taskId
      ${readQuestions} AND ${details('type')}='ask'
        AND r.state NOT IN ('answered','expired','withdrawn','superseded')
        AND ${details('callEnded')} IS NULL AND (${details('expiresAt')} IS NULL OR ${details('expiresAt')}>?4)
        AND EXISTS (SELECT 1 FROM records req
          WHERE req.id=${details('requestId')} AND req.session_id=s.id AND req.state='open'
            AND json_extract(req.value,'$.data.input.details.messageId')=r.id
            AND json_extract(req.value,'$.data.input.kind')='input'
            AND json_type(req.value,'$.data.input.approval') IS NULL)
        AND (CASE WHEN ${details('standalone')}=1 THEN ${explicitGrant}
          ELSE EXISTS (SELECT 1 FROM records task
            WHERE task.id=${details('taskId')} AND task.kind='task' AND task.session_id=s.id) END)
      ORDER BY time DESC,r.id DESC ${page}`,
      )
      .all(
        input.folder,
        input.session,
        input.id,
        input.now,
        input.offset,
        inboxPageSize + 1,
      ) as QuestionRow[];
  }

  notices(input: Lookup, topic: string): NoticeRow[] {
    // Keep records first so SQLite can stop at the end of the ordered topic page.
    return this.db
      .query(
        `SELECT ${messages},${details('sharedTopic')} AS topic,
        CASE WHEN ${details('noticeInvalidation.reason')} IS NOT NULL THEN ${details('noticeInvalidation.reason')}
          WHEN r.state IN ('expired','withdrawn','superseded') THEN r.state
          WHEN ${details('callEnded')}=1 OR ${details('expiresAt')}<=?4 THEN 'expired'
          ELSE 'current' END AS validity
      FROM records r INDEXED BY records_inbox_notices
      CROSS JOIN sessions s ON s.id=r.session_id
      CROSS JOIN conversations c ON c.session_id=s.id
      WHERE ${otherConversations} AND ${matchId} AND r.kind='msg'
        AND ${details('type')}='notify' AND json_type(r.value,'$.data.sharedTopic')='text'
        AND lower(${details('sharedTopic')})=lower(?7) AND ${explicitGrant}
        AND (?8 OR validity='current')
      ORDER BY time DESC,r.id DESC ${page}`,
      )
      .all(
        input.folder,
        input.session,
        input.id,
        input.now,
        input.offset,
        inboxPageSize + 1,
        topic,
        Number(input.history),
      ) as NoticeRow[];
  }
}
