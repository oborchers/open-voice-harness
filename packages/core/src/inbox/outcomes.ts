import type { CallId, DatabasePort, SessionId, TaskId } from '../contracts';

type OutcomeState = 'completed' | 'failed' | 'cancelled' | 'unknown';
type Period = 'sinceCallEnd' | 'earlier' | 'unclassified';
type OutcomeDetails = {
  sequence: number;
  source: string;
  title: string;
  topic?: string;
  state: OutcomeState;
  time: string;
  period: Period;
};
type Outcome = (OutcomeDetails & { taskId: TaskId }) | (OutcomeDetails & { callId: CallId });

// Use the last outcome entry for each saved execution. The originating call
// also has a tool_result entry for its receipt, which is not the task outcome.
const outcomes = `WITH outcomes AS (
  SELECT max(sequence) AS sequence, coalesce(
    json_extract(value,'$.taskId'), json_extract(value,'$.toolEvent.callId')
  ) AS id
  FROM transcript
  WHERE session_id=?1 AND (
    json_extract(value,'$.toolEvent.kind')='agent_result'
    OR (json_extract(value,'$.toolEvent.kind')='task_reply'
      AND json_extract(value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'))
  )
  GROUP BY id
), resolved AS (
  SELECT outcomes.sequence, record.kind, record.id, json_extract(entry.value,'$.time') AS time,
    CASE record.kind WHEN 'task' THEN record.state
      ELSE json_extract(record.value,'$.data.remoteTask.state') END AS state,
    CASE record.kind WHEN 'task' THEN json_extract(record.value,'$.data.agent')
      ELSE json_extract(record.value,'$.data.remoteTask.server') END AS source,
    CASE record.kind WHEN 'task' THEN json_extract(record.value,'$.data.title')
      ELSE json_extract(record.value,'$.data.remoteTask.tool') END AS title,
    CASE record.kind WHEN 'task' THEN json_extract(record.value,'$.data.topic') END AS topic
  FROM outcomes JOIN records AS record ON record.id=outcomes.id AND record.session_id=?1
  JOIN transcript AS entry ON entry.session_id=?1 AND entry.sequence=outcomes.sequence
  WHERE record.kind='task' OR (
    record.kind='call' AND json_type(record.value,'$.data.remoteTask.taskId')='text'
    AND json_type(record.value,'$.data.taskId') IS NULL
  )
)`;
const outcomeStates = "state IN ('completed','failed','cancelled','unknown')";
const period = `CASE WHEN ?2 IS NULL THEN 'unclassified'
  WHEN sequence>?2 THEN 'sinceCallEnd' ELSE 'earlier' END`;

export class ConversationOutcomes {
  constructor(private readonly db: DatabasePort) {}

  counts(session: SessionId, boundary: number | null) {
    const rows = this.db
      .query(
        `${outcomes} SELECT state,${period} AS period,count(*) AS count FROM resolved
        WHERE ${outcomeStates} GROUP BY period,state`,
      )
      .all(session, boundary) as { state: OutcomeState; period: Period; count: number }[];
    const groups: { [key in Period]: Partial<Record<OutcomeState, number>> } = {
      sinceCallEnd: {},
      earlier: {},
      unclassified: {},
    };
    for (const { state, period, count } of rows) groups[period][state] = count;
    return groups;
  }

  page(
    session: SessionId,
    input: { boundary: number | null; history: boolean; limit: number; offset: number },
  ): Outcome[] {
    return this.db
      .query(
        `${outcomes} SELECT sequence,state,time,${period} AS period,
        substr(source,1,160) AS source,substr(title,1,160) AS title,topic,
        CASE kind WHEN 'task' THEN id END AS taskId,
        CASE kind WHEN 'call' THEN id END AS callId
        FROM resolved WHERE ${outcomeStates} AND (?3 OR sequence>?2)
        ORDER BY sequence DESC LIMIT ?4 OFFSET ?5`,
      )
      .all(session, input.boundary, Number(input.history), input.limit, input.offset)
      .map((row) => {
        const { taskId, callId, topic, ...details } = row as {
          taskId: TaskId | null;
          callId: CallId | null;
          topic: string | null;
        } & Omit<OutcomeDetails, 'topic'>;
        const outcome = { ...details, ...(topic && { topic }) };
        return taskId ? { ...outcome, taskId } : { ...outcome, callId: callId! };
      });
  }
}
