export const migration3 = {
  version: 3,
  sql: `
  DROP TABLE session_questions;
  UPDATE records SET value=json_remove(value,'$.data.in_reply_to')
    WHERE kind='msg' AND json_type(value,'$.data.in_reply_to') IS NOT NULL;
  CREATE INDEX records_open_mcp_tasks ON records(session_id,id)
    WHERE kind='call' AND json_extract(value,'$.data.remoteTask.state') IN ('dispatching','working','input_required');
`,
};
