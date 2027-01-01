/**
 * Storage of the working folder: events that no conversation owns, decisions and the canvas.
 * `events` is built again because a folder event has no session. Its sequence is the cursor of every
 * stream, so the counter of SQLite goes on where it stood, also when the newest events are gone.
 */
export const migration22 = {
  version: 22,
  sql: `
  ALTER TABLE events RENAME TO events_021;
  CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT REFERENCES sessions(id), folder TEXT,
    time TEXT NOT NULL, value TEXT NOT NULL, CHECK((session_id IS NULL) <> (folder IS NULL)));
  INSERT INTO events(seq,session_id,time,value) SELECT seq,session_id,time,value FROM events_021 ORDER BY seq;
  -- A row at the old counter, written and removed again, carries the counter over.
  INSERT INTO events(seq,folder,time,value) SELECT seq,'','','{}'
    FROM (SELECT max(seq) AS seq FROM sqlite_sequence WHERE name='events_021')
    WHERE seq>(SELECT coalesce(max(seq),0) FROM events);
  DELETE FROM events WHERE folder='';
  DROP TABLE events_021;
  CREATE INDEX events_session_seq ON events(session_id,seq);
  CREATE INDEX events_session_type ON events(session_id,json_extract(value,'$.type'));
  CREATE INDEX events_time_seq ON events(time,seq);
  CREATE INDEX events_type_seq ON events(json_extract(value,'$.type'),seq);

  CREATE TABLE senders (folder TEXT NOT NULL, principal TEXT NOT NULL, name TEXT NOT NULL,
    host TEXT NOT NULL DEFAULT '', reply_to TEXT, parent TEXT, group_name TEXT, run TEXT, intent TEXT,
    status TEXT, status_at TEXT, status_expires_at TEXT, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
    PRIMARY KEY(folder,principal,name,host));

  CREATE TABLE decisions (id TEXT PRIMARY KEY, folder TEXT NOT NULL, key TEXT NOT NULL,
    sender TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL, series_key TEXT,
    series_edition TEXT, position INTEGER, class TEXT, run TEXT, snoozed_until TEXT, value TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(folder,key));
  CREATE INDEX decisions_state ON decisions(folder,state);
  CREATE INDEX decisions_series ON decisions(folder,series_key,series_edition,position)
    WHERE series_key IS NOT NULL;
  CREATE TABLE decision_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT,
    decision_id TEXT NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
    time TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL);
  CREATE INDEX decision_entries_decision ON decision_entries(decision_id,seq);

  CREATE TABLE documents (id TEXT PRIMARY KEY, folder TEXT NOT NULL, series TEXT NOT NULL,
    edition TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(folder,series,edition));

  -- A released item is gone from the canvas for good. Its number and reference are free again.
  CREATE TABLE canvas_items (id TEXT PRIMARY KEY, folder TEXT NOT NULL, ref TEXT NOT NULL,
    number INTEGER, on_canvas INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
    set_name TEXT, used_at TEXT NOT NULL, opened_at TEXT, released_at TEXT);
  CREATE UNIQUE INDEX canvas_items_ref ON canvas_items(folder,ref) WHERE released_at IS NULL;
  CREATE UNIQUE INDEX canvas_items_number ON canvas_items(folder,number) WHERE released_at IS NULL;
  CREATE TABLE canvas_views (item_id TEXT NOT NULL REFERENCES canvas_items(id) ON DELETE CASCADE,
    class TEXT NOT NULL CHECK(class IN ('desk','phone')), x INTEGER, y INTEGER, w INTEGER, h INTEGER,
    z INTEGER NOT NULL DEFAULT 0, shelved INTEGER NOT NULL DEFAULT 0, folded INTEGER NOT NULL DEFAULT 0,
    zoom INTEGER NOT NULL DEFAULT 100, PRIMARY KEY(item_id,class));
  CREATE TABLE canvas_commands (seq INTEGER PRIMARY KEY AUTOINCREMENT, folder TEXT NOT NULL,
    time TEXT NOT NULL, author TEXT NOT NULL, action TEXT NOT NULL, input TEXT NOT NULL,
    changes TEXT NOT NULL, undone_by INTEGER);
  CREATE INDEX canvas_commands_folder ON canvas_commands(folder,seq);
`,
};
