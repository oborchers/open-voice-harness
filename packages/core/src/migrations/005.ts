export const migration5 = {
  version: 5,
  sql: `
    CREATE TABLE usage_coverage (started_at TEXT NOT NULL);
    CREATE TABLE usage_evidence (
      id TEXT PRIMARY KEY NOT NULL,
      time TEXT NOT NULL,
      value TEXT NOT NULL
    );
    CREATE INDEX usage_time ON usage_evidence (time, id);
    CREATE TABLE usage_connections (
      id TEXT PRIMARY KEY NOT NULL,
      seen_at TEXT NOT NULL,
      closed_at TEXT,
      value TEXT NOT NULL
    );
  `,
};
