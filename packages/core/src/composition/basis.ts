import type { DatabasePort } from '../contracts';

/** A decision in one of these states asks for nothing any more. */
export const finished: readonly string[] = ['done', 'failed', 'closed'];

/** True while a decision that still waits says the ID, in its references or its words. */
function waiting(db: DatabasePort, folder: string, id: string): boolean {
  return !!db
    .query(
      `SELECT 1 FROM decisions WHERE folder=?1 AND instr(value,?2)>0
      AND state NOT IN (SELECT value FROM json_each(?3))`,
    )
    .get(folder, id, JSON.stringify(finished));
}

/** Whether a decision of the same sender names the sheet, in `refs` or in an option. */
export function namedByDecision(
  db: DatabasePort,
  folder: string,
  principal: string,
  id: string,
): boolean {
  return !!db
    .query(
      `SELECT 1 FROM decisions d WHERE d.folder=?1 AND json_extract(d.value,'$.principal')=?2 AND (
        EXISTS (SELECT 1 FROM json_each(d.value,'$.content.refs') WHERE value=?3)
        OR EXISTS (SELECT 1 FROM json_each(d.value,'$.content.options')
          WHERE json_extract(value,'$.ref')=?3))`,
    )
    .get(folder, principal, id);
}

/** What a decision or a sheet rests on, which is kept only while something still says its ID. */
export function basisUse(db: DatabasePort, folder: string) {
  return {
    /** A waiting decision or a current sheet still says the ID of the file. */
    mentioned: (id: string): boolean =>
      waiting(db, folder, id) ||
      !!db
        .query(`SELECT 1 FROM documents WHERE folder=? AND state='current' AND instr(value,?)>0`)
        .get(folder, id),
    /** Sheets that never show on their own and that no waiting decision names. */
    idleSheets(): string[] {
      const sheets = db
        .query(
          `SELECT id, json_extract(value,'$.principal') AS principal,
            json_extract(value,'$.basis') AS basis
          FROM documents WHERE folder=? AND state='current'`,
        )
        .all(folder) as { id: string; principal: string; basis: number | null }[];
      return sheets
        .filter(
          ({ id, principal, basis }) =>
            (basis || namedByDecision(db, folder, principal, id)) && !waiting(db, folder, id),
        )
        .map(({ id }) => id);
    },
  };
}
