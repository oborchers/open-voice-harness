import type { DatabasePort } from './contracts';

const schema = `
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, folder TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), time TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS idempotency (scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope,key));
  CREATE INDEX IF NOT EXISTS events_session_seq ON events(session_id,seq);
  CREATE INDEX IF NOT EXISTS records_session ON records(session_id);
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
  CREATE TABLE IF NOT EXISTS tokens (digest TEXT PRIMARY KEY, sender TEXT NOT NULL, agent_submit INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS voice_state (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS browser_sessions (digest TEXT PRIMARY KEY, context TEXT NOT NULL, claim TEXT NOT NULL, value TEXT NOT NULL, expires INTEGER NOT NULL, deadline INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS conversation_entries (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS conversation_entries_session ON conversation_entries(session_id,sequence);
  CREATE TABLE IF NOT EXISTS conversation_memory (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS summary_charges (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, usd REAL NOT NULL);
  CREATE TABLE IF NOT EXISTS conversations (ordinal INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id), title TEXT NOT NULL, title_open INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, activity_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS selected_conversations (folder TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id));
  CREATE TABLE IF NOT EXISTS transcript (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS transcript_session_sequence ON transcript(session_id,sequence);
  CREATE TABLE IF NOT EXISTS live_recordings (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS approval_modes (folder TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('ask','auto')));
  CREATE TABLE IF NOT EXISTS typed_inputs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS typed_inputs_session ON typed_inputs(session_id);
`;

export function initializeSchema(db: DatabasePort): void {
  db.transaction(() => db.exec(schema));
}
