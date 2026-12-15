import type { CallId, DatabasePort, SessionId, TaskId } from './contracts';

type OutcomeState = 'completed' | 'failed' | 'cancelled' | 'unknown';
type Outcome =
  | { taskId: TaskId; source: string; title: string; state: OutcomeState }
  | { callId: CallId; source: string; title: string; state: OutcomeState };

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
  SELECT outcomes.sequence, record.kind, record.id,
    CASE record.kind WHEN 'task' THEN record.state
      ELSE json_extract(record.value,'$.data.remoteTask.state') END AS state,
    CASE record.kind WHEN 'task' THEN json_extract(record.value,'$.data.agent')
      ELSE json_extract(record.value,'$.data.remoteTask.server') END AS source,
    CASE record.kind WHEN 'task' THEN json_extract(record.value,'$.data.title')
      ELSE json_extract(record.value,'$.data.remoteTask.tool') END AS title
  FROM outcomes JOIN records AS record ON record.id=outcomes.id AND record.session_id=?1
  WHERE record.kind='task' OR (
    record.kind='call' AND json_type(record.value,'$.data.remoteTask.taskId')='text'
    AND json_type(record.value,'$.data.taskId') IS NULL
  )
)`;
const outcomeStates = "state IN ('completed','failed','cancelled','unknown')";

export class ConversationOutcomes {
  constructor(private readonly db: DatabasePort) {}

  counts(session: SessionId) {
    const rows = this.db
      .query(
        `${outcomes} SELECT state,count(*) AS count FROM resolved
        WHERE ${outcomeStates} GROUP BY state`,
      )
      .all(session) as { state: OutcomeState; count: number }[];
    return Object.fromEntries(rows.map(({ state, count }) => [state, count]));
  }

  page(session: SessionId, limit: number, offset: number): Outcome[] {
    return this.db
      .query(
        `${outcomes} SELECT state,substr(source,1,160) AS source,substr(title,1,160) AS title,
        CASE kind WHEN 'task' THEN id END AS taskId,
        CASE kind WHEN 'call' THEN id END AS callId
        FROM resolved WHERE ${outcomeStates} ORDER BY sequence DESC LIMIT ? OFFSET ?`,
      )
      .all(session, limit, offset)
      .map((row) => {
        const { taskId, callId, ...outcome } = row as {
          taskId: TaskId | null;
          callId: CallId | null;
          source: string;
          title: string;
          state: OutcomeState;
        };
        return taskId ? { ...outcome, taskId } : { ...outcome, callId: callId! };
      });
  }
}
