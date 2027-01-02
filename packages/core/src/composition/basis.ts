import type { DatabasePort } from '../contracts';

/** A decision in one of these states leaves the lists. A failed one stays listed and keeps all. */
const over: readonly string[] = ['done', 'closed'];

/** True while a listed decision says the ID, in its references or its words. */
function waiting(db: DatabasePort, folder: string, id: string): boolean {
  return !!db
    .query(
      `SELECT 1 FROM decisions WHERE folder=?1 AND instr(value,?2)>0
      AND state NOT IN (SELECT value FROM json_each(?3))`,
    )
    .get(folder, id, JSON.stringify(over));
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
    /**
     * A listed decision, a current sheet, a sheet that such a decision names, an item of the
     * canvas or an order says the ID.
     */
    mentioned: (id: string): boolean =>
      waiting(db, folder, id) ||
      !!db
        .query('SELECT 1 FROM canvas_items WHERE folder=? AND ref=? AND released_at IS NULL')
        .get(folder, id) ||
      !!db
        .query("SELECT 1 FROM orders WHERE folder=? AND state<>'withdrawn' AND instr(value,?)>0")
        .get(folder, id) ||
      (
        db
          .query(`SELECT id,state FROM documents WHERE folder=? AND instr(value,?)>0`)
          .all(folder, id) as { id: string; state: string }[]
      ).some((sheet) => sheet.state === 'current' || waiting(db, folder, sheet.id)),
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
