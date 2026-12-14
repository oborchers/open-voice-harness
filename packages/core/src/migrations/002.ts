export const migration2 = {
  version: 2,
  sql: `
  CREATE TABLE IF NOT EXISTS session_questions (
    reference TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    sender TEXT NOT NULL, question TEXT NOT NULL, reply_id TEXT, delivery_unknown INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS session_questions_open ON session_questions(session_id,reference) WHERE reply_id IS NULL;
  CREATE INDEX IF NOT EXISTS transcript_voice_input
    ON transcript(session_id,json_extract(value,'$.providerGen'),coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId')),sequence)
    WHERE json_extract(value,'$.role')='user' AND json_extract(value,'$.origin')='voice'
      AND coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId')) IS NOT NULL;
`,
};
