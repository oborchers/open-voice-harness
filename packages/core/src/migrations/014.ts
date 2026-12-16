export const migration14 = {
  version: 14,
  sql: `
    CREATE TABLE conversation_text_models (
      session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      model TEXT NOT NULL
    );
  `,
};
