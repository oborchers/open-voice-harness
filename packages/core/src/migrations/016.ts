/** Reads the latest inbox change for a snapshot without scanning every retained event. */
export const migration16 = {
  version: 16,
  sql: `
    CREATE INDEX IF NOT EXISTS events_type_seq ON events(json_extract(value,'$.type'),seq);
  `,
};
