import type { DatabasePort } from './contracts';

export const migrations = [
  `CREATE TABLE sessions (id TEXT PRIMARY KEY, folder TEXT NOT NULL, value TEXT NOT NULL);
   CREATE TABLE records (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
   CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), time TEXT NOT NULL, value TEXT NOT NULL);
   CREATE TABLE idempotency (scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope,key));`,
  `CREATE INDEX events_session_seq ON events(session_id,seq);
   CREATE INDEX records_session ON records(session_id);
   CREATE TABLE retention (singleton INTEGER PRIMARY KEY CHECK(singleton=1), floor INTEGER NOT NULL);
   INSERT INTO retention VALUES(1,0);
   CREATE TABLE tokens (digest TEXT PRIMARY KEY, sender TEXT NOT NULL);`,
  `CREATE TABLE voice_state (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);`,
  `CREATE TABLE browser_sessions (digest TEXT PRIMARY KEY, context TEXT NOT NULL, claim TEXT NOT NULL, value TEXT NOT NULL, expires INTEGER NOT NULL, deadline INTEGER NOT NULL);`,
  `CREATE TABLE conversation_entries (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, text TEXT NOT NULL);
   CREATE INDEX conversation_entries_session ON conversation_entries(session_id,sequence);
   CREATE TABLE conversation_memory (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
   CREATE TABLE summary_charges (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, usd REAL NOT NULL);`,
  `CREATE TABLE conversations (ordinal INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id), title TEXT NOT NULL, title_open INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, activity_at TEXT NOT NULL);
   CREATE TABLE selected_conversations (folder TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id));
   CREATE TABLE transcript (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
   CREATE INDEX transcript_session_sequence ON transcript(session_id,sequence);
   INSERT INTO conversations(session_id,title,created_at,activity_at)
     SELECT s.id,'',coalesce(min(e.time),'1970-01-01T00:00:00.000Z'),coalesce(max(e.time),'1970-01-01T00:00:00.000Z') FROM sessions s LEFT JOIN events e ON e.session_id=s.id GROUP BY s.id ORDER BY s.rowid;
   INSERT INTO transcript(session_id,value)
     SELECT session_id,json_object('conversationId',replace(session_id,'ses_','conv_'),'time',time,'role',json_extract(value,'$.data.role'),'text',json_extract(value,'$.data.text'),'origin','voice','hearing',CASE WHEN json_extract(value,'$.data.role')='user' THEN 'received' ELSE 'uncertain' END)
     FROM events WHERE json_extract(value,'$.type')='live.transcript' AND json_extract(value,'$.data.role') IN ('user','assistant') AND length(json_extract(value,'$.data.text'))>0 ORDER BY seq;
   INSERT INTO transcript(session_id,value)
     SELECT v.session_id,json_object('conversationId',replace(v.session_id,'ses_','conv_'),'time',c.activity_at,'role',json_extract(h.value,'$.role'),'text',json_extract(h.value,'$.text'),'origin','voice','hearing',CASE WHEN json_extract(h.value,'$.role')='user' THEN 'received' ELSE 'uncertain' END)
     FROM voice_state v JOIN conversations c ON c.session_id=v.session_id,json_each(v.value,'$.history') h WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id=v.session_id AND json_extract(e.value,'$.type')='live.transcript') ORDER BY v.rowid,cast(h.key AS INTEGER);
   INSERT OR IGNORE INTO idempotency(scope,key,fingerprint,result)
     SELECT CASE WHEN instr(i.scope,s.id||':notify:')=1 THEN json_array(s.folder,'message','notify',substr(i.scope,length(s.id)+9)) ELSE json_array(s.folder,'message','ask',substr(i.scope,length(s.id)+6)) END,i.key,i.fingerprint,i.result
     FROM idempotency i JOIN sessions s ON instr(i.scope,s.id||':notify:')=1 OR instr(i.scope,s.id||':ask:')=1 ORDER BY s.rowid;
   UPDATE conversations SET title=coalesce((SELECT substr(json_extract(value,'$.text'),1,120) FROM transcript WHERE session_id=conversations.session_id AND json_extract(value,'$.role')='user' ORDER BY sequence LIMIT 1),''),title_open=CASE WHEN EXISTS (SELECT 1 FROM transcript WHERE session_id=conversations.session_id AND json_extract(value,'$.role')='user') THEN 0 ELSE 1 END;`,
  `CREATE TABLE approval_modes (folder TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('ask','auto')));`,
  `CREATE TABLE typed_inputs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL);
   CREATE INDEX typed_inputs_session ON typed_inputs(session_id);`,
  `ALTER TABLE tokens ADD COLUMN agent_submit INTEGER NOT NULL DEFAULT 0;`,
] as const;
export function migrate(db: DatabasePort): void {
  const row = db.query('PRAGMA user_version').get() as { user_version: number };
  if (row.user_version > migrations.length)
    throw new Error('Database version is newer than this runtime');
  db.transaction(() => {
    migrations.forEach((sql, index) => {
      if (index >= row.user_version) {
        db.exec(sql);
        db.exec(`PRAGMA user_version = ${index + 1}`);
      }
    });
  });
}
