-- Base schema and legacy row shapes from 1437922, before backend contracts.
CREATE TABLE sessions (id TEXT PRIMARY KEY, folder TEXT NOT NULL, value TEXT NOT NULL);
   CREATE TABLE records (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
   CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), time TEXT NOT NULL, value TEXT NOT NULL);
   CREATE TABLE idempotency (scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope,key));
CREATE INDEX events_session_seq ON events(session_id,seq);
   CREATE INDEX records_session ON records(session_id);
   CREATE TABLE retention (singleton INTEGER PRIMARY KEY CHECK(singleton=1), floor INTEGER NOT NULL);
   INSERT INTO retention VALUES(1,0);
   CREATE TABLE tokens (digest TEXT PRIMARY KEY, sender TEXT NOT NULL);
CREATE TABLE voice_state (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
CREATE TABLE browser_sessions (digest TEXT PRIMARY KEY, context TEXT NOT NULL, claim TEXT NOT NULL, value TEXT NOT NULL, expires INTEGER NOT NULL, deadline INTEGER NOT NULL);
CREATE TABLE conversation_entries (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, text TEXT NOT NULL);
   CREATE INDEX conversation_entries_session ON conversation_entries(session_id,sequence);
   CREATE TABLE conversation_memory (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
   CREATE TABLE summary_charges (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, usd REAL NOT NULL);
PRAGMA user_version = 5;
INSERT INTO sessions VALUES('ses_11111111111111111111111111','/fixture','{"id":"ses_11111111111111111111111111","folder":"/fixture","state":"created","clientGen":0,"providerGen":0,"backendGen":0,"playbackEpoch":0}');
INSERT INTO records VALUES('task_11111111111111111111111111','ses_11111111111111111111111111','{"id":"task_11111111111111111111111111","sessionId":"ses_11111111111111111111111111","state":"completed","data":{"agent":"Legacy task","output":"Finished"}}');
