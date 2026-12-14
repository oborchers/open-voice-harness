// This scratch database is recreated for each capture.
export const initialHearingCaptureSchema = `
  PRAGMA secure_delete=ON;
  CREATE TABLE chunks (
    id INTEGER PRIMARY KEY,
    session TEXT NOT NULL,
    received REAL NOT NULL,
    source TEXT NOT NULL,
    generation INTEGER NOT NULL,
    segment INTEGER,
    metadata TEXT NOT NULL,
    pcm BLOB NOT NULL
  );
  CREATE INDEX chunks_window ON chunks(session, received);
  CREATE INDEX chunks_segment ON chunks(session, source, generation, segment);
  CREATE TABLE exported (session TEXT PRIMARY KEY);
`;
