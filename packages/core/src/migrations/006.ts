export const migration6 = {
  version: 6,
  sql: `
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
    CREATE INDEX usage_session_time
      ON usage_evidence (json_extract(value,'$.sessionId'), time, id);

    -- Recover calls retained in the earlier schema. Their ownership changes had no call ID,
    -- but only a new call or a process boundary can split their elapsed interval.
    WITH boundaries AS (
      SELECT seq, session_id, time, json_extract(value,'$.type') AS kind
      FROM events
      WHERE json_extract(value,'$.type') IN
        ('call.started','call.client','voice.finished','server.started','server.stopped')
    ), calls AS (
      SELECT start.*, (
        SELECT min(b.seq) FROM boundaries b WHERE b.seq>start.seq
          AND (b.kind IN ('server.started','server.stopped') OR
               (b.session_id=start.session_id AND b.kind IN ('voice.finished','call.started')))
      ) AS end_seq
      FROM boundaries start WHERE start.kind='call.started'
    )
    INSERT INTO conversation_calls
      SELECT start.session_id, 'imported:' || start.seq, 0, round(unixepoch(start.time,'subsec')*1000),
        max(round(unixepoch(start.time,'subsec')*1000), round(unixepoch(
          CASE WHEN finish.kind='voice.finished' THEN finish.time ELSE
            coalesce((SELECT max(b.time) FROM boundaries b
              WHERE b.kind='call.client' AND b.session_id=start.session_id
                AND b.seq>start.seq AND (start.end_seq IS NULL OR b.seq<start.end_seq)), start.time)
          END, 'subsec')*1000)),
        CASE WHEN finish.kind='voice.finished' THEN 1 ELSE 2 END
      FROM calls start LEFT JOIN boundaries finish ON finish.seq=start.end_seq
      JOIN sessions s ON s.id=start.session_id ORDER BY start.seq;

    -- Earlier call boundaries may have been pruned from the diagnostic log.
    INSERT INTO conversation_call_gaps
      SELECT c.session_id FROM conversations c
      WHERE (SELECT floor FROM retention)>0
        AND NOT EXISTS (SELECT 1 FROM events WHERE time<=c.created_at);
  `,
};
