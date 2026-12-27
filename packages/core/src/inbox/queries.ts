import type { InboxReadFilter, MessageId, SessionId } from '../contracts';
import { activeSender, noticeReadAccess } from '../message';
import { readPredicate } from './preferences';

export type InboxLookup = {
  folder: string;
  session: SessionId | null;
  id: string | null;
  offset: number;
  now: string;
  history: boolean;
  before?: { id: MessageId; time: string } | number;
  includeHidden?: true;
  /** Filters before paging, so a page of a filtered view is never empty while later pages match. */
  readState?: InboxReadFilter;
};

const scope = 's.folder=?1 AND s.id IS NOT ?2';
const matchId = '(?3 IS NULL OR r.id=?3)';
const origin =
  "r.id,s.id AS sessionId,coalesce(nullif(substr(c.title,1,160),''),'New conversation') AS title,c.created_at AS originCreatedAt";
const page = 'LIMIT ?6 OFFSET ?5';
const readClause = (input: InboxLookup, revision: string) =>
  input.readState ? ` AND ${readPredicate(input.readState, 'r.id', revision)}` : '';
const olderMessage = (input: InboxLookup) => (input.before ? '(time,r.id)<(?7,?8)' : '?8 IS NULL');
const visibleNotice = 'NOT EXISTS (SELECT 1 FROM inbox_hidden_notices h WHERE h.message_id=r.id)';
const quote = (column: string) =>
  `CASE WHEN ?3 IS NULL THEN substr(${column},1,160) ELSE ${column} END`;
export const outcomes = `json_extract(t.value,'$.toolEvent.kind')='agent_result'
  OR (json_extract(t.value,'$.toolEvent.kind')='task_reply'
      AND json_extract(t.value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'))`;
const callEnd = "json_extract(v.value,'$.lastCallEnd.sequence')";
const details = (field: string) => `json_extract(r.value,'$.data.${field}')`;
const messages = `${origin},r.state,${details('taskId')} AS taskId,substr(${details('sender')},1,160) AS source,
  ${details('sourceRef')} AS sourceRef,${details('createdAt')} AS time,
  ${details('topic')} AS topic,${details('context')} AS context,
  ${details('expiresAt')} AS expiresAt,${quote(details('text'))} AS text`;
const readQuestions = `FROM sessions s JOIN conversations c ON c.session_id=s.id
  JOIN records r INDEXED BY records_inbox_questions ON r.session_id=s.id
  WHERE ${scope} AND ${matchId} AND r.kind='msg'`;
export const inboxPageSize = 5;

function messageBefore(input: InboxLookup) {
  const before = typeof input.before === 'object' ? input.before : undefined;
  return [before?.time ?? null, before?.id ?? null] as const;
}

export function outcomesQuery(input: InboxLookup, keys = false) {
  return {
    sql: `WITH latest AS (
        SELECT s.id AS session_id, max(t.sequence) AS sequence,
          coalesce(json_extract(t.value,'$.taskId'),json_extract(t.value,'$.toolEvent.callId')) AS outcome_id
        FROM sessions s JOIN transcript t INDEXED BY transcript_inbox_outcomes ON t.session_id=s.id
        WHERE ${scope} AND (${outcomes})
        GROUP BY s.id,outcome_id
      )
      SELECT ${
        keys
          ? 'r.id,t.sequence AS revision'
          : `${origin},t.sequence,json_extract(t.value,'$.time') AS time,
        substr(json_extract(t.value,'$.toolEvent.source'),1,160) AS source,
        substr(coalesce(json_extract(t.value,'$.toolEvent.title'),
          json_extract(t.value,'$.toolEvent.tool')),1,160) AS subject,
        ${details('topic')} AS topic,
        json_extract(t.value,'$.toolEvent.state') AS state,
        CASE WHEN ${callEnd} IS NULL THEN 'unclassified'
             WHEN t.sequence>${callEnd} THEN 'sinceCallEnd' ELSE 'earlier' END AS period,
        ${quote("json_extract(t.value,'$.text')")} AS text`
      }
      FROM latest JOIN transcript t ON t.sequence=latest.sequence
      JOIN records r ON r.id=latest.outcome_id AND r.session_id=latest.session_id
      JOIN sessions s ON s.id=latest.session_id
      JOIN conversations c ON c.session_id=s.id
      LEFT JOIN voice_state v ON v.session_id=s.id
      WHERE ${matchId} AND (?7 IS NULL OR t.sequence<?7) AND (?4 OR ${callEnd} IS NULL OR t.sequence>${callEnd})
        ${readClause(input, 't.sequence')}
        AND (CASE r.kind
          WHEN 'task' THEN r.state
          WHEN 'call' THEN CASE WHEN ${details('remoteTask.taskId')} IS NOT NULL
            AND json_type(r.value,'$.data.taskId') IS NULL THEN ${details('remoteTask.state')} END
          END)=json_extract(t.value,'$.toolEvent.state')
      ORDER BY t.sequence DESC ${page}`,
    values: [
      input.folder,
      input.session,
      input.id,
      Number(input.history),
      keys ? 0 : input.offset,
      keys ? -1 : inboxPageSize + 1,
      typeof input.before === 'number' ? input.before : null,
    ] satisfies (string | number | null)[],
  };
}

export function questionsQuery(input: InboxLookup, keys = false) {
  return {
    sql: `SELECT ${keys ? `r.id,0 AS revision,${details('createdAt')} AS time` : messages},'question' AS kind
      ${readQuestions} AND ${details('type')}='ask'
        AND r.state NOT IN ('answered','expired','withdrawn','superseded')
        AND ${details('callEnded')} IS NULL AND (${details('expiresAt')} IS NULL OR ${details('expiresAt')}>?4)
        AND EXISTS (SELECT 1 FROM records req
          WHERE req.id=${details('requestId')} AND req.session_id=s.id AND req.state='open'
            AND json_extract(req.value,'$.data.input.details.messageId')=r.id
            AND json_extract(req.value,'$.data.input.kind')='input'
            AND json_type(req.value,'$.data.input.approval') IS NULL)
        AND (?2 IS NULL OR CASE WHEN ${details('standalone')}=1 THEN ${activeSender(details('principal'), '?4')}
          ELSE EXISTS (SELECT 1 FROM records task
            WHERE task.id=${details('taskId')} AND task.kind='task' AND task.session_id=s.id) END)
        AND ${olderMessage(input)}${readClause(input, '0')}
      ORDER BY time DESC,r.id DESC ${page}`,
    values: [
      input.folder,
      input.session,
      input.id,
      input.now,
      keys ? 0 : input.offset,
      keys ? -1 : inboxPageSize + 1,
      ...messageBefore(input),
    ] satisfies (string | number | null)[],
  };
}

const received = (field: string) => details(`received.${field}`);

/** Texts that another sender wrote, one entry each, at the last version that sender wrote. */
export function artifactsQuery(input: InboxLookup, keys = false) {
  return {
    sql: `SELECT ${
      keys
        ? `r.id,${received('revision')} AS revision,${received('time')} AS time`
        : `${origin},${received('revision')} AS revision,${received('time')} AS time,
      substr(${received('sender')},1,160) AS source,${details('title')} AS subject,
      ${details('topic')} AS topic,
      ${quote(details('text'))} AS text`
    }
      FROM sessions s JOIN conversations c ON c.session_id=s.id
      JOIN records r ON r.session_id=s.id
      WHERE ${scope} AND ${matchId} AND r.kind='art' AND ${received('revision')} IS NOT NULL
        AND ${olderMessage(input)}${readClause(input, received('revision'))}
      ORDER BY time DESC,r.id DESC ${page}`,
    values: [
      input.folder,
      input.session,
      input.id,
      input.now,
      keys ? 0 : input.offset,
      keys ? -1 : inboxPageSize + 1,
      ...messageBefore(input),
    ] satisfies (string | number | null)[],
  };
}

/** The unread texts of one conversation, newest first. */
export function unreadTextsQuery(session: SessionId, limit: number, offset: number) {
  return {
    sql: `SELECT r.id AS artifactId,${details('title')} AS title,
        substr(${received('sender')},1,160) AS sender,${details('topic')} AS topic
      FROM records r
      WHERE r.session_id=?1 AND r.kind='art' AND ${received('revision')} IS NOT NULL
        AND ${readPredicate('unread', 'r.id', received('revision'))}
      ORDER BY ${received('time')} DESC,r.id DESC LIMIT ?2 OFFSET ?3`,
    values: [session, limit, offset] satisfies (string | number)[],
  };
}

export function noticesQuery(
  input: InboxLookup & { reader: 'model' | 'operator' },
  topics?: string[],
  keys = false,
) {
  // Reader authority is independent of the optional topic filter. The index records_inbox_notices
  // covers a removed tag: it stays unused and goes with the next schema change.
  const match = input.id === null ? '?3 IS NULL' : 'r.id=?3';
  const visible =
    input.reader === 'model'
      ? noticeReadAccess(details('principal'), 's.id', '?4')
      : input.includeHidden
        ? '1'
        : visibleNotice;
  const filter =
    topics === undefined
      ? '?9 IS NULL'
      : `${details('topic')} IN (SELECT value FROM json_each(?9))`;
  return {
    sql: `SELECT ${keys ? `r.id,0 AS revision,${details('createdAt')} AS time` : messages},
        CASE WHEN ${details('noticeInvalidation.reason')} IS NOT NULL THEN ${details('noticeInvalidation.reason')}
          WHEN r.state IN ('expired','withdrawn','superseded') THEN r.state
          WHEN ${details('callEnded')}=1 OR ${details('expiresAt')}<=?4 THEN 'expired'
          WHEN EXISTS (SELECT 1 FROM records task WHERE task.id=${details('taskId')}
            AND task.session_id=r.session_id AND task.kind='task'
            AND task.state IN ('completed','failed','cancelled')) THEN 'superseded'
          ELSE 'current' END AS validity
      FROM records r INDEXED BY records_inbox_time
      CROSS JOIN sessions s ON s.id=r.session_id
      CROSS JOIN conversations c ON c.session_id=s.id
      WHERE ${scope} AND ${match} AND r.kind='msg'
        AND ${details('type')}='notify' AND ${details('principal')} IS NOT 'runtime'
        AND ${visible} AND ${filter} AND ${olderMessage(input)}
        AND (?10 OR validity='current')${readClause(input, '0')}
      ORDER BY time DESC,r.id DESC ${page}`,
    values: [
      input.folder,
      input.session,
      input.id,
      input.now,
      keys ? 0 : input.offset,
      keys ? -1 : inboxPageSize + 1,
      ...messageBefore(input),
      topics ? JSON.stringify(topics) : null,
      Number(input.history),
    ] satisfies (string | number | null)[],
  };
}
