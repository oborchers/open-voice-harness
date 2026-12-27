-- A runtime database that OVH v0.15.0 created, with one conversation, as SQL.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE sessions (id TEXT PRIMARY KEY, folder TEXT NOT NULL, value TEXT NOT NULL);
INSERT INTO sessions VALUES('ses_01MAVJP438TAAWTT7BATHK75D7','/tmp/ovh-example','{"id":"ses_01MAVJP438TAAWTT7BATHK75D7","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","folder":"/tmp/ovh-example","state":"created","clientGen":0,"providerGen":0,"backendGen":0,"playbackEpoch":0}');
CREATE TABLE records (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL,
    kind TEXT GENERATED ALWAYS AS (substr(id,1,instr(id,'_')-1)) STORED,
    state TEXT GENERATED ALWAYS AS (json_extract(value,'$.state')) STORED);
CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), time TEXT NOT NULL, value TEXT NOT NULL);
INSERT INTO events VALUES(1,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.504Z','{"schemaVersion":1,"seq":1,"time":"2026-12-27T11:03:02.504Z","type":"session.created","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"runtime","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"id":"ses_01MAVJP438TAAWTT7BATHK75D7","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","folder":"/tmp/ovh-example","state":"created","clientGen":0,"providerGen":0,"backendGen":0,"playbackEpoch":0}}');
INSERT INTO events VALUES(2,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.514Z','{"schemaVersion":1,"seq":2,"time":"2026-12-27T11:03:02.514Z","type":"server.started","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"version":"0.15.0","profile":"default"}}');
INSERT INTO events VALUES(3,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.547Z','{"schemaVersion":1,"seq":3,"time":"2026-12-27T11:03:02.547Z","type":"config.changed","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"fields":["profile.live.adapters.gpt-live","profile.live.adapter","profile.prompt","profile.secret_store","profile.mcp_servers","profile.tools"]}}');
INSERT INTO events VALUES(4,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.571Z','{"schemaVersion":1,"seq":4,"time":"2026-12-27T11:03:02.571Z","type":"config.changed","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"fields":["profile.tools.enabled","profile.agents"]}}');
INSERT INTO events VALUES(5,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.577Z','{"schemaVersion":1,"seq":5,"time":"2026-12-27T11:03:02.577Z","type":"config.changed","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"fields":["profile.live.adapters.gpt-live.maxCostUsd","profile.live.adapters.gpt-live.voice"]}}');
INSERT INTO events VALUES(6,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.580Z','{"schemaVersion":1,"seq":6,"time":"2026-12-27T11:03:02.580Z","type":"config.changed","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"fields":["profile.summary","profile.conversation_titles"]}}');
INSERT INTO events VALUES(7,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.584Z','{"schemaVersion":1,"seq":7,"time":"2026-12-27T11:03:02.584Z","type":"conversation.transcript","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"runtime","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"role":"user","text":"Use PostgreSQL for the ledger.","origin":"typed","hearing":"received","typedMessageId":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","attachments":[],"conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","time":"2026-12-27T11:03:02.584Z","sequence":1}}');
INSERT INTO events VALUES(8,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.584Z','{"schemaVersion":1,"seq":8,"time":"2026-12-27T11:03:02.584Z","type":"conversations.changed","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"runtime","refs":[],"clientGen":0,"providerGen":0,"data":{}}');
INSERT INTO events VALUES(9,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.584Z','{"schemaVersion":1,"seq":9,"time":"2026-12-27T11:03:02.584Z","type":"conversation.message","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"id":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","input":{"text":"Use PostgreSQL for the ledger."},"state":"queued"}}');
INSERT INTO events VALUES(10,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.586Z','{"schemaVersion":1,"seq":10,"time":"2026-12-27T11:03:02.586Z","type":"conversation.message","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"id":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","input":{"text":"Use PostgreSQL for the ledger."},"state":"running"}}');
INSERT INTO events VALUES(11,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.589Z','{"schemaVersion":1,"seq":11,"time":"2026-12-27T11:03:02.589Z","type":"conversation.message_delta","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"id":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","position":0,"text":"I will keep that decision."}}');
INSERT INTO events VALUES(12,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.590Z','{"schemaVersion":1,"seq":12,"time":"2026-12-27T11:03:02.590Z","type":"conversation.transcript","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"runtime","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"role":"assistant","text":"I will keep that decision.","origin":"typed","hearing":"received","typedMessageId":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","time":"2026-12-27T11:03:02.589Z","sequence":2}}');
INSERT INTO events VALUES(13,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:02.590Z','{"schemaVersion":1,"seq":13,"time":"2026-12-27T11:03:02.590Z","type":"conversation.message","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{"id":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","input":{"text":"Use PostgreSQL for the ledger."},"state":"completed","response":"I will keep that decision.","finish":"stop"}}');
INSERT INTO events VALUES(14,'ses_01MAVJP438TAAWTT7BATHK75D7','2026-12-27T11:03:04.092Z','{"schemaVersion":1,"seq":14,"time":"2026-12-27T11:03:04.092Z","type":"server.stopped","sessionId":"ses_01MAVJP438TAAWTT7BATHK75D7","source":"audio","refs":["ses_01MAVJP438TAAWTT7BATHK75D7"],"clientGen":0,"providerGen":0,"data":{}}');
CREATE TABLE idempotency (scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope,key));
INSERT INTO idempotency VALUES('local:typed:ses_01MAVJP438TAAWTT7BATHK75D7','fixture-/v1/conversations/conv_01MAVJP438TAAWTT7BATHK75D7/messages','{"text":"Use PostgreSQL for the ledger."}','"txt_01MAVJP45QYGVTSTXTVRNFYAKZ"');
CREATE TABLE acp_output_text (id INTEGER PRIMARY KEY, value TEXT NOT NULL UNIQUE);
CREATE TABLE acp_output (task_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE, start INTEGER NOT NULL, end INTEGER NOT NULL, text_id INTEGER NOT NULL REFERENCES acp_output_text(id), PRIMARY KEY(task_id,start));
CREATE TABLE retention (singleton INTEGER PRIMARY KEY CHECK(singleton=1), floor INTEGER NOT NULL);
INSERT INTO retention VALUES(1,0);
CREATE TABLE issued_tokens (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL, agent_submit INTEGER NOT NULL);
CREATE TABLE configured_token (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, digest TEXT NOT NULL,
    enabled INTEGER NOT NULL, revoked INTEGER NOT NULL);
CREATE TABLE voice_state (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
CREATE TABLE browser_sessions (digest TEXT PRIMARY KEY, context TEXT NOT NULL, claim TEXT NOT NULL, value TEXT NOT NULL, expires INTEGER NOT NULL, deadline INTEGER NOT NULL);
CREATE TABLE conversation_entries (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, text TEXT NOT NULL);
INSERT INTO conversation_entries VALUES(1,'ses_01MAVJP438TAAWTT7BATHK75D7','user','Use PostgreSQL for the ledger.');
INSERT INTO conversation_entries VALUES(2,'ses_01MAVJP438TAAWTT7BATHK75D7','assistant','I will keep that decision.');
CREATE TABLE conversation_memory (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
CREATE TABLE summary_charges (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, usd REAL NOT NULL);
CREATE TABLE conversations (
    ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id),
    title TEXT NOT NULL,
    title_open INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    activity_at TEXT NOT NULL,
    title_state TEXT CHECK(title_state IN ('attempted','manual','model')),
    conversation_folder_id INTEGER REFERENCES conversation_folders(id),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1))
  );
INSERT INTO conversations VALUES(1,'ses_01MAVJP438TAAWTT7BATHK75D7','',1,'2026-12-27T11:03:02.504Z','2026-12-27T11:03:02.589Z',NULL,NULL,0,0);
CREATE TABLE selected_conversations (folder TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id));
INSERT INTO selected_conversations VALUES('/tmp/ovh-example','ses_01MAVJP438TAAWTT7BATHK75D7');
CREATE TABLE transcript (sequence INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL,
    model_value TEXT NOT NULL);
INSERT INTO transcript VALUES(1,'ses_01MAVJP438TAAWTT7BATHK75D7','{"role":"user","text":"Use PostgreSQL for the ledger.","origin":"typed","hearing":"received","typedMessageId":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","attachments":[],"conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","time":"2026-12-27T11:03:02.584Z"}','{"role":"user","text":"Use PostgreSQL for the ledger.","attachments":[]}');
INSERT INTO transcript VALUES(2,'ses_01MAVJP438TAAWTT7BATHK75D7','{"role":"assistant","text":"I will keep that decision.","origin":"typed","hearing":"received","typedMessageId":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","time":"2026-12-27T11:03:02.589Z"}','{"role":"assistant","text":"I will keep that decision."}');
CREATE TABLE model_attachments (session_id TEXT NOT NULL REFERENCES sessions(id),
    attachment_id TEXT NOT NULL, first_sequence INTEGER NOT NULL REFERENCES transcript(sequence) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL, PRIMARY KEY(session_id,attachment_id));
CREATE TABLE live_recordings (session_id TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
CREATE TABLE approval_modes (folder TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('ask','auto')));
CREATE TABLE typed_inputs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), value TEXT NOT NULL,
    state TEXT GENERATED ALWAYS AS (json_extract(value,'$.state')) STORED);
INSERT INTO typed_inputs VALUES('txt_01MAVJP45QYGVTSTXTVRNFYAKZ','ses_01MAVJP438TAAWTT7BATHK75D7','{"id":"txt_01MAVJP45QYGVTSTXTVRNFYAKZ","conversationId":"conv_01MAVJP438TAAWTT7BATHK75D7","input":{"text":"Use PostgreSQL for the ledger."},"state":"completed","response":"I will keep that decision.","finish":"stop"}');
CREATE TABLE typed_output (id TEXT NOT NULL REFERENCES typed_inputs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(id,position));
CREATE TABLE hosted_results (session_id TEXT NOT NULL REFERENCES sessions(id),
    id TEXT NOT NULL, PRIMARY KEY(session_id,id));
CREATE TABLE oauth_key (id INTEGER PRIMARY KEY CHECK(id=1), sealed TEXT NOT NULL);
CREATE TABLE oauth_clients (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, confirmed INTEGER NOT NULL, sealed TEXT NOT NULL
  );
CREATE TABLE oauth_families (
    id TEXT PRIMARY KEY, deadline INTEGER NOT NULL, expires INTEGER NOT NULL, sealed TEXT NOT NULL
  );
CREATE TABLE oauth_codes (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, sealed TEXT NOT NULL,
    family TEXT REFERENCES oauth_families(id) ON DELETE CASCADE
  );
CREATE TABLE oauth_tokens (
    id TEXT PRIMARY KEY, family TEXT NOT NULL REFERENCES oauth_families(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
  );
CREATE TABLE usage_coverage (started_at TEXT NOT NULL);
INSERT INTO usage_coverage VALUES('2026-12-27T11:03:02.502Z');
CREATE TABLE usage_evidence (
    id TEXT PRIMARY KEY NOT NULL,
    time TEXT NOT NULL,
    value TEXT NOT NULL
  );
CREATE TABLE usage_connections (
    id TEXT PRIMARY KEY NOT NULL,
    seen_at TEXT NOT NULL,
    closed_at TEXT,
    value TEXT NOT NULL
  );
CREATE TABLE conversation_calls (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    call_id TEXT NOT NULL,
    part INTEGER NOT NULL,
    started_ms INTEGER NOT NULL,
    seen_ms INTEGER NOT NULL,
    ended INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, call_id, part)
  );
CREATE TABLE conversation_call_gaps (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE
  );
CREATE TABLE acp_result_files (
    id TEXT PRIMARY KEY NOT NULL DEFAULT ('upl_Z' || substr(hex(randomblob(13)), 1, 25)),
    task_id TEXT NOT NULL,
    start INTEGER NOT NULL,
    end INTEGER NOT NULL,
    name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    UNIQUE (task_id, start),
    FOREIGN KEY (task_id, start) REFERENCES acp_output(task_id, start) ON DELETE CASCADE
  );
CREATE TABLE conversation_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    working_folder TEXT NOT NULL,
    name TEXT NOT NULL,
    UNIQUE (working_folder, name)
  );
CREATE TABLE inbox_hidden_notices (
    message_id TEXT PRIMARY KEY NOT NULL REFERENCES records(id) ON DELETE CASCADE
  );
CREATE TABLE conversation_text_models (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    model TEXT NOT NULL
  );
CREATE TABLE inbox_read_preferences (
    record_id TEXT PRIMARY KEY NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(revision>=0),
    state TEXT NOT NULL CHECK(state IN ('unknown','unread','read'))
  );
CREATE TABLE conversation_text_efforts (
    session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    effort TEXT NOT NULL
  );
PRAGMA writable_schema=ON;
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence VALUES('conversations',1);
INSERT INTO sqlite_sequence VALUES('events',14);
INSERT INTO sqlite_sequence VALUES('transcript',2);
INSERT INTO sqlite_sequence VALUES('conversation_entries',2);
CREATE TRIGGER acp_output_cleanup AFTER DELETE ON acp_output
  WHEN NOT EXISTS (SELECT 1 FROM acp_output WHERE text_id=OLD.text_id)
  BEGIN
    DELETE FROM acp_output_text WHERE id=OLD.text_id;
  END;
CREATE INDEX events_session_seq ON events(session_id,seq);
CREATE INDEX events_session_type ON events(session_id,json_extract(value,'$.type'));
CREATE INDEX events_time_seq ON events(time,seq);
CREATE INDEX records_session ON records(session_id);
CREATE INDEX records_kind ON records(session_id,kind);
CREATE INDEX records_open_tasks ON records(session_id) WHERE kind='task' AND state IN ('queued','accepted','starting','running','waiting_input','cancel_requested','unknown');
CREATE INDEX records_working_tasks ON records(session_id) WHERE kind='task' AND state IN ('queued','accepted','starting','running','waiting_input');
CREATE INDEX records_task_order ON records(session_id,state IN ('completed','failed','cancelled'), CASE WHEN state IN ('completed','failed','cancelled') THEN json_extract(value,'$.data.finishedAt') END DESC, id DESC) WHERE kind='task';
CREATE INDEX records_open_requests ON records(session_id) WHERE kind='req' AND state='open';
CREATE INDEX records_failed_forwards ON records(session_id) WHERE kind='req' AND json_extract(value,'$.data.forward_failed')=1;
CREATE INDEX records_message_origin ON records(session_id,json_extract(value,'$.data.originId')) WHERE kind='msg';
CREATE INDEX records_live_calls ON records(session_id) WHERE kind='call' AND state IN ('requested','running');
CREATE INDEX records_unfinished_calls ON records(session_id,coalesce(json_extract(value,'$.data.taskId'),'')) WHERE kind='call' AND state IN ('requested','running','waiting_input');
CREATE INDEX records_actionable_calls ON records(session_id) WHERE kind='call' AND state IN ('requested','running','waiting_input','unknown');
CREATE INDEX records_task_notices ON records(session_id) WHERE kind='task' AND json_extract(value,'$.data.noticePending')=1;
CREATE INDEX records_pending_attempts ON records(session_id) WHERE kind='att' AND state='pending';
CREATE INDEX records_message_attempts ON records(session_id,json_extract(value,'$.data.messageId')) WHERE kind='att';
CREATE UNIQUE INDEX records_call_key ON records(session_id,coalesce(json_extract(value,'$.data.taskId'),''),json_extract(value,'$.data.scope'),json_extract(value,'$.data.providerCallId')) WHERE kind='call';
CREATE INDEX records_call_results ON records(session_id,json_extract(value,'$.data.taskId')) WHERE kind='call' AND json_type(value,'$.data.result') IS NOT NULL;
CREATE INDEX acp_output_by_text ON acp_output(text_id);
CREATE INDEX issued_tokens_sender ON issued_tokens(sender);
CREATE INDEX conversation_entries_session ON conversation_entries(session_id,sequence);
CREATE INDEX transcript_session_sequence ON transcript(session_id,sequence);
CREATE INDEX transcript_task ON transcript(session_id,json_extract(value,'$.taskId')) WHERE json_type(value,'$.kind') IS NULL;
CREATE INDEX transcript_typed ON transcript(session_id,json_extract(value,'$.typedMessageId')) WHERE json_extract(value,'$.role')='user';
CREATE INDEX transcript_typed_replies ON transcript(session_id,sequence) WHERE json_extract(value,'$.role')='assistant' AND json_type(value,'$.typedMessageId') IS NOT NULL;
CREATE INDEX model_attachments_order ON model_attachments(session_id,first_sequence,ordinal);
CREATE INDEX model_attachments_transcript ON model_attachments(first_sequence);
CREATE INDEX transcript_playback ON transcript(session_id,json_extract(value,'$.providerGen'),json_extract(value,'$.responseId'))
    WHERE json_extract(value,'$.role')='assistant' AND json_extract(value,'$.hearing')='uncertain';
CREATE INDEX typed_inputs_session ON typed_inputs(session_id);
CREATE INDEX typed_inputs_pending ON typed_inputs(session_id) WHERE state IN ('queued','running','sent');
CREATE INDEX oauth_tokens_family ON oauth_tokens(family);
CREATE INDEX transcript_voice_input
    ON transcript(session_id,json_extract(value,'$.providerGen'),coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId')),sequence)
    WHERE json_extract(value,'$.role')='user' AND json_extract(value,'$.origin')='voice'
    AND coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId')) IS NOT NULL;
CREATE INDEX records_open_mcp_tasks ON records(session_id,id)
    WHERE kind='call' AND json_extract(value,'$.data.remoteTask.state') IN ('dispatching','working','input_required');
CREATE INDEX usage_time ON usage_evidence (time, id);
CREATE INDEX usage_session_time
    ON usage_evidence (json_extract(value,'$.sessionId'), time, id);
CREATE INDEX conversation_folders_scope ON conversation_folders(working_folder,id);
CREATE INDEX conversations_conversation_folder
    ON conversations(conversation_folder_id,ordinal) WHERE conversation_folder_id IS NOT NULL;
CREATE INDEX sessions_folder ON sessions(folder);
CREATE INDEX transcript_inbox_outcomes ON transcript(session_id,sequence)
    WHERE json_extract(value,'$.toolEvent.kind')='agent_result'
    OR (json_extract(value,'$.toolEvent.kind')='task_reply'
    AND json_extract(value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown'));
CREATE INDEX records_inbox_questions ON records(session_id,json_extract(value,'$.data.createdAt') DESC)
    WHERE kind='msg' AND json_extract(value,'$.data.type')='ask'
    AND state NOT IN ('answered','expired','withdrawn','superseded');
CREATE INDEX records_inbox_notices ON records(lower(json_extract(value,'$.data.sharedTopic')),
    json_extract(value,'$.data.createdAt') DESC,id DESC)
    WHERE kind='msg' AND json_extract(value,'$.data.type')='notify'
    AND json_type(value,'$.data.sharedTopic')='text';
CREATE INDEX conversations_listing ON conversations(archived,pinned DESC,ordinal DESC);
CREATE INDEX records_inbox_time ON records(
    json_extract(value,'$.data.createdAt') DESC,id DESC
    ) WHERE kind='msg' AND json_extract(value,'$.data.type')='notify'
    AND json_extract(value,'$.data.principal') IS NOT 'runtime';
CREATE INDEX events_type_seq ON events(json_extract(value,'$.type'),seq);
CREATE INDEX records_queued_messages ON records(session_id) WHERE kind='msg' AND state='queued';
CREATE INDEX records_open_messages ON records(session_id,json_extract(value,'$.data.principal')) WHERE kind='msg' AND state NOT IN ('answered','expired','withdrawn','superseded') AND (json_extract(value,'$.data.type')='ask' OR state<>'accepted');
PRAGMA writable_schema=OFF;
COMMIT;
PRAGMA user_version = 21;
