import type { DatabasePort } from './contracts';

export const openTasks =
  "kind='task' AND state IN ('queued','accepted','starting','running','waiting_input','cancel_requested','unknown')";
export const workingTasks =
  "kind='task' AND state IN ('queued','accepted','starting','running','waiting_input')";
const terminalTask = "state IN ('completed','failed','cancelled')";
export const taskOrder = `${terminalTask}, CASE WHEN ${terminalTask} THEN json_extract(value,'$.data.finishedAt') END DESC, id DESC`;
export const openRequests = "kind='req' AND state='open'";
export const failedForwards = "kind='req' AND json_extract(value,'$.data.forward_failed')=1";
export const queuedMessages = "kind='msg' AND state IN ('queued','uncertain')";
export const openMessages =
  "kind='msg' AND state NOT IN ('answered','expired','withdrawn','superseded') AND (json_extract(value,'$.data.type')='ask' OR state NOT IN ('heard','context_accepted'))";
export const liveCalls = "kind='call' AND state IN ('requested','running')";
export const unfinishedCalls = "kind='call' AND state IN ('requested','running','waiting_input')";
export const actionableCalls =
  "kind='call' AND state IN ('requested','running','waiting_input','unknown')";
export const pendingAttempts = "kind='att' AND state='pending'";
export const taskNotices = "kind='task' AND json_extract(value,'$.data.noticePending')=1";
export const pendingTyped = "state IN ('queued','running','sent')";
export const transcriptUserVoice =
  "json_extract(value,'$.role')='user' AND json_extract(value,'$.origin')='voice'";
export const transcriptInputId =
  "coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId'))";
export const transcriptProviderGen = "json_extract(value,'$.providerGen')";

const migrateToVersion2 = `
  CREATE TABLE IF NOT EXISTS session_questions (
    reference TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    sender TEXT NOT NULL, question TEXT NOT NULL, reply_id TEXT, delivery_unknown INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS session_questions_open ON session_questions(session_id,reference) WHERE reply_id IS NULL;
  CREATE INDEX IF NOT EXISTS transcript_voice_input
    ON transcript(session_id,json_extract(value,'$.providerGen'),coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId')),sequence)
    WHERE json_extract(value,'$.role')='user' AND json_extract(value,'$.origin')='voice'
      AND coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId')) IS NOT NULL;
`;

// Keep published steps fixed. Append a step for each schema change, using ALTER TABLE for new columns.
const migrations = [migrateToVersion2];

const schema = `
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, folder TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL,
    kind TEXT GENERATED ALWAYS AS (substr(id,1,instr(id,'_')-1)) STORED,
    state TEXT GENERATED ALWAYS AS (json_extract(value,'$.state')) STORED);
  CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), time TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS idempotency (scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope,key));
  CREATE TABLE IF NOT EXISTS session_questions (
    reference TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    sender TEXT NOT NULL, question TEXT NOT NULL, reply_id TEXT, delivery_unknown INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS session_questions_open ON session_questions(session_id,reference) WHERE reply_id IS NULL;
  CREATE INDEX IF NOT EXISTS events_session_seq ON events(session_id,seq);
  CREATE INDEX IF NOT EXISTS events_session_type ON events(session_id,json_extract(value,'$.type'));
  CREATE INDEX IF NOT EXISTS events_time_seq ON events(time,seq);
  CREATE INDEX IF NOT EXISTS records_session ON records(session_id);
  CREATE INDEX IF NOT EXISTS records_kind ON records(session_id,kind);
  CREATE INDEX IF NOT EXISTS records_open_tasks ON records(session_id) WHERE ${openTasks};
  CREATE INDEX IF NOT EXISTS records_working_tasks ON records(session_id) WHERE ${workingTasks};
  CREATE INDEX IF NOT EXISTS records_task_order ON records(session_id,${taskOrder}) WHERE kind='task';
  CREATE INDEX IF NOT EXISTS records_open_requests ON records(session_id) WHERE ${openRequests};
  CREATE INDEX IF NOT EXISTS records_failed_forwards ON records(session_id) WHERE ${failedForwards};
  CREATE INDEX IF NOT EXISTS records_queued_messages ON records(session_id) WHERE ${queuedMessages};
  CREATE INDEX IF NOT EXISTS records_open_messages ON records(session_id,json_extract(value,'$.data.principal')) WHERE ${openMessages};
  CREATE INDEX IF NOT EXISTS records_message_origin ON records(session_id,json_extract(value,'$.data.originId')) WHERE kind='msg';
  CREATE INDEX IF NOT EXISTS records_live_calls ON records(session_id) WHERE ${liveCalls};
  CREATE INDEX IF NOT EXISTS records_unfinished_calls ON records(session_id,coalesce(json_extract(value,'$.data.taskId'),'')) WHERE ${unfinishedCalls};
  CREATE INDEX IF NOT EXISTS records_actionable_calls ON records(session_id) WHERE ${actionableCalls};
  CREATE INDEX IF NOT EXISTS records_task_notices ON records(session_id) WHERE ${taskNotices};
  CREATE INDEX IF NOT EXISTS records_pending_attempts ON records(session_id) WHERE ${pendingAttempts};
  CREATE INDEX IF NOT EXISTS records_message_attempts ON records(session_id,json_extract(value,'$.data.messageId')) WHERE kind='att';
  CREATE UNIQUE INDEX IF NOT EXISTS records_call_key ON records(session_id,coalesce(json_extract(value,'$.data.taskId'),''),json_extract(value,'$.data.scope'),json_extract(value,'$.data.providerCallId')) WHERE kind='call';
  CREATE INDEX IF NOT EXISTS records_call_results ON records(session_id,json_extract(value,'$.data.taskId')) WHERE kind='call' AND json_type(value,'$.data.result') IS NOT NULL;
  CREATE TABLE IF NOT EXISTS acp_output_text (id INTEGER PRIMARY KEY, value TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS acp_output (task_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE, start INTEGER NOT NULL, end INTEGER NOT NULL, text_id INTEGER NOT NULL REFERENCES acp_output_text(id), PRIMARY KEY(task_id,start));
  CREATE INDEX IF NOT EXISTS acp_output_by_text ON acp_output(text_id);
  CREATE TRIGGER IF NOT EXISTS acp_output_cleanup AFTER DELETE ON acp_output
  WHEN NOT EXISTS (SELECT 1 FROM acp_output WHERE text_id=OLD.text_id)
  BEGIN
    DELETE FROM acp_output_text WHERE id=OLD.text_id;
  END;
  CREATE TABLE IF NOT EXISTS retention (singleton INTEGER PRIMARY KEY CHECK(singleton=1), floor INTEGER NOT NULL);
  INSERT INTO retention VALUES(1,0) ON CONFLICT(singleton) DO NOTHING;
  CREATE TABLE IF NOT EXISTS issued_tokens (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL, agent_submit INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS issued_tokens_sender ON issued_tokens(sender);
  CREATE TABLE IF NOT EXISTS configured_token (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, digest TEXT NOT NULL,
    enabled INTEGER NOT NULL, revoked INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS voice_state (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS browser_sessions (digest TEXT PRIMARY KEY, context TEXT NOT NULL, claim TEXT NOT NULL, value TEXT NOT NULL, expires INTEGER NOT NULL, deadline INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS conversation_entries (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS conversation_entries_session ON conversation_entries(session_id,sequence);
  CREATE TABLE IF NOT EXISTS conversation_memory (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS summary_charges (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, usd REAL NOT NULL);
  CREATE TABLE IF NOT EXISTS conversations (ordinal INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id), title TEXT NOT NULL, title_open INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, activity_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS selected_conversations (folder TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id));
  CREATE TABLE IF NOT EXISTS transcript (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL,
    model_value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS transcript_session_sequence ON transcript(session_id,sequence);
  CREATE INDEX IF NOT EXISTS transcript_task ON transcript(session_id,json_extract(value,'$.taskId')) WHERE json_type(value,'$.kind') IS NULL;
  CREATE INDEX IF NOT EXISTS transcript_typed ON transcript(session_id,json_extract(value,'$.typedMessageId')) WHERE json_extract(value,'$.role')='user';
  CREATE INDEX IF NOT EXISTS transcript_typed_replies ON transcript(session_id,sequence) WHERE json_extract(value,'$.role')='assistant' AND json_type(value,'$.typedMessageId') IS NOT NULL;
  CREATE TABLE IF NOT EXISTS model_attachments (session_id TEXT NOT NULL REFERENCES sessions(id),
    attachment_id TEXT NOT NULL, first_sequence INTEGER NOT NULL REFERENCES transcript(sequence) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL, PRIMARY KEY(session_id,attachment_id));
  CREATE INDEX IF NOT EXISTS model_attachments_order ON model_attachments(session_id,first_sequence,ordinal);
  CREATE INDEX IF NOT EXISTS model_attachments_transcript ON model_attachments(first_sequence);
  CREATE INDEX IF NOT EXISTS transcript_playback ON transcript(session_id,json_extract(value,'$.providerGen'),json_extract(value,'$.responseId'))
    WHERE json_extract(value,'$.role')='assistant' AND json_extract(value,'$.hearing')='uncertain';
  CREATE INDEX IF NOT EXISTS transcript_voice_input ON transcript(session_id,${transcriptProviderGen},${transcriptInputId},sequence)
    WHERE ${transcriptUserVoice} AND ${transcriptInputId} IS NOT NULL;
  CREATE TABLE IF NOT EXISTS live_recordings (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS approval_modes (folder TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('ask','auto')));
  CREATE TABLE IF NOT EXISTS typed_inputs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL,
    state TEXT GENERATED ALWAYS AS (json_extract(value,'$.state')) STORED);
  CREATE INDEX IF NOT EXISTS typed_inputs_session ON typed_inputs(session_id);
  CREATE INDEX IF NOT EXISTS typed_inputs_pending ON typed_inputs(session_id) WHERE ${pendingTyped};
  CREATE TABLE IF NOT EXISTS typed_output (id TEXT NOT NULL REFERENCES typed_inputs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(id,position));
  CREATE TABLE IF NOT EXISTS hosted_results (session_id TEXT NOT NULL REFERENCES sessions(id),
    id TEXT NOT NULL, PRIMARY KEY(session_id,id));
  CREATE TABLE IF NOT EXISTS oauth_key (id INTEGER PRIMARY KEY CHECK(id=1), sealed TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS oauth_clients (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, confirmed INTEGER NOT NULL, sealed TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS oauth_families (
    id TEXT PRIMARY KEY, deadline INTEGER NOT NULL, expires INTEGER NOT NULL, sealed TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS oauth_codes (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, sealed TEXT NOT NULL,
    family TEXT REFERENCES oauth_families(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS oauth_tokens (
    id TEXT PRIMARY KEY, family TEXT NOT NULL REFERENCES oauth_families(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS oauth_tokens_family ON oauth_tokens(family);
`;

export function initializeSchema(db: DatabasePort): void {
  initializeVersionedSchema(db, schema, migrations);
}

export function initializeVersionedSchema(
  db: DatabasePort,
  currentSchema: string,
  steps: readonly string[],
): void {
  // The first step upgrades version 1 to version 2.
  const schemaVersion = 1 + steps.length;
  db.transaction(() => {
    const { user_version: version } = db.query('PRAGMA user_version').get() as {
      user_version: number;
    };
    if (version === schemaVersion) return;
    if (
      version < 0 ||
      version > schemaVersion ||
      (version === 0 && db.query('SELECT 1 FROM sqlite_schema LIMIT 1').get())
    ) {
      throw new Error(
        `SQLite schema version ${version} is unsupported. Expected ${schemaVersion}. ` +
          'Keep the existing database and set state_path to a new file to start with empty state.',
      );
    }
    if (version === 0) {
      db.exec(currentSchema);
    } else {
      for (const step of steps.slice(version - 1)) db.exec(step);
    }
    db.exec(`PRAGMA user_version = ${schemaVersion}`);
  });
}
