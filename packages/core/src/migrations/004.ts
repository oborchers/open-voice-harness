export const migration4 = {
  version: 4,
  sql: 'ALTER TABLE issued_tokens ADD COLUMN transcript_verify INTEGER NOT NULL DEFAULT 0;',
};
