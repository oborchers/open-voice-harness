// Registered as 015 when the preceding model-selection migration is integrated.
export const migration14 = {
  version: 14,
  sql: `
    CREATE TABLE inbox_read_preferences (
      record_id TEXT PRIMARY KEY NOT NULL REFERENCES records(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision>=0),
      state TEXT NOT NULL CHECK(state IN ('unknown','unread','read'))
    );
    INSERT INTO inbox_read_preferences(record_id,revision,state)
      SELECT id,0,'unknown' FROM records WHERE kind='msg';
    INSERT INTO inbox_read_preferences(record_id,revision,state)
      SELECT r.id,latest.sequence,'unknown' FROM (
        SELECT t.session_id,max(t.sequence) AS sequence,
          coalesce(json_extract(t.value,'$.taskId'),json_extract(t.value,'$.toolEvent.callId')) AS outcome_id
        FROM transcript t INDEXED BY transcript_inbox_outcomes
        WHERE json_extract(t.value,'$.toolEvent.kind')='agent_result'
          OR (json_extract(t.value,'$.toolEvent.kind')='task_reply'
            AND json_extract(t.value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'))
        GROUP BY t.session_id,outcome_id
      ) latest JOIN records r ON r.id=latest.outcome_id AND r.session_id=latest.session_id;
  `,
};
