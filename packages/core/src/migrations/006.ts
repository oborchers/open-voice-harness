export const migration6 = {
  version: 6,
  sql: `ALTER TABLE conversations ADD COLUMN title_state TEXT
    CHECK(title_state IN ('attempted','manual','model'));`,
};
