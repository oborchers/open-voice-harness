export const migration10 = {
  version: 10,
  sql: `
    CREATE INDEX sessions_folder ON sessions(folder);
    CREATE INDEX transcript_inbox_outcomes ON transcript(session_id,sequence)
      WHERE json_extract(value,'$.toolEvent.kind')='agent_result'
         OR (json_extract(value,'$.toolEvent.kind')='task_reply'
             AND json_extract(value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'));
    CREATE INDEX records_inbox_questions ON records(session_id,json_extract(value,'$.data.createdAt') DESC)
      WHERE kind='msg' AND json_extract(value,'$.data.type')='ask'
        AND state NOT IN ('answered','expired','withdrawn','superseded');
    CREATE INDEX records_inbox_notices ON records(lower(json_extract(value,'$.data.sharedTopic')),
      session_id,json_extract(value,'$.data.createdAt') DESC)
      WHERE kind='msg' AND json_extract(value,'$.data.type')='notify'
        AND json_type(value,'$.data.sharedTopic')='text';
  `,
};
