/** Stores the reasoning effort for typed replies per conversation. Purely additive; no data is rewritten. */
export const migration17 = {
  version: 17,
  sql: `
    CREATE TABLE conversation_text_efforts (
      session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      effort TEXT NOT NULL
    );
  `,
};
