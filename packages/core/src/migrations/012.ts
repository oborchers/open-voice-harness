export const migration12 = {
  version: 12,
  sql: `
    ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1));
    ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
    CREATE INDEX conversations_listing ON conversations(archived,pinned DESC,ordinal DESC);
  `,
};
