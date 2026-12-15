export const migration7 = {
  version: 7,
  sql: `ALTER TABLE conversations ADD COLUMN title_state TEXT
    CHECK(title_state IN ('attempted','manual','model'));`,
};
