import { Database } from 'bun:sqlite';
import type { RecallIndex, RecallMatch, RecallQuery, RecallSection } from '@ovh/core/contracts';

const matching = `FROM sections WHERE sections MATCH ?1
  AND source IN (SELECT value FROM json_each(?2))
  AND (?3 IS NULL OR time>=?3) AND (?4 IS NULL OR time<?4)`;

/** SQLite FTS5 in memory. Nothing is stored: it is built again after a restart. */
export function memoryRecallIndex(): RecallIndex {
  const db = new Database(':memory:', { strict: true });
  db.exec(`CREATE VIRTUAL TABLE sections USING fts5(
    search, source UNINDEXED, time UNINDEXED, payload UNINDEXED,
    tokenize='unicode61 remove_diacritics 2')`);
  const versions = new Map<string, string>();
  const drop = (source: string) => {
    db.query('DELETE FROM sections WHERE source=?').run(source);
    versions.delete(source);
  };
  const write = db.transaction(
    (source: string, version: string, sections: readonly RecallSection[]) => {
      drop(source);
      const insert = db.query('INSERT INTO sections VALUES(?,?,?,?)');
      for (const { search, ...section } of sections)
        insert.run(search, source, section.time, JSON.stringify(section));
      versions.set(source, version);
    },
  );
  return {
    version: (source) => versions.get(source),
    replace: (source, version, sections) => write(source, version, sections),
    retain: (sources) => {
      for (const source of versions.keys()) if (!sources.has(source)) drop(source);
    },
    find: (query) => find(db, query),
  };
}

function find(db: Database, { words, sources, from, before, limit, offset }: RecallQuery) {
  // A word of one or two letters would start too many others, so it has to stand alone.
  const match = words.map((word) => (word.length > 2 ? `"${word}"*` : `"${word}"`)).join(' OR ');
  const filter = [match, JSON.stringify(sources), from ?? null, before ?? null];
  const { total } = db.query(`SELECT count(*) AS total ${matching}`).get(...filter) as {
    total: number;
  };
  const rows = db
    .query(
      `SELECT source, payload ${matching} ORDER BY bm25(sections), time DESC LIMIT ?5 OFFSET ?6`,
    )
    .all(...filter, limit, offset) as { source: string; payload: string }[];
  return {
    total,
    matches: rows.map(({ source, payload }) => ({
      source,
      section: JSON.parse(payload) as RecallMatch['section'],
    })),
  };
}
