export const migration13 = {
  version: 13,
  sql: `
    CREATE TABLE inbox_hidden_notices (
      message_id TEXT PRIMARY KEY NOT NULL REFERENCES records(id) ON DELETE CASCADE
    );

    CREATE INDEX records_inbox_time ON records(
      json_extract(value,'$.data.createdAt') DESC,id DESC
    ) WHERE kind='msg' AND json_extract(value,'$.data.type')='notify'
      AND json_extract(value,'$.data.principal') IS NOT 'runtime';
  `,
};
