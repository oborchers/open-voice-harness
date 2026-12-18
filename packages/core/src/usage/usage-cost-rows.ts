import type { DatabasePort } from '../contracts';

type CostRow = { value: string; time: string; id: string; closed_at: string | null };

export function* costRows(db: Pick<DatabasePort, 'query'>, from: string) {
  // Keep the index scans bounded even when few earlier connections overlap the period.
  const connections = db.query(
    `SELECT c.id, e.time, c.closed_at, e.value FROM usage_connections c
     JOIN usage_evidence e USING(id) WHERE c.id>? ORDER BY c.id LIMIT 256`,
  );
  let id = '';
  for (;;) {
    const rows = connections.all(id) as CostRow[];
    if (!rows.length) break;
    id = rows.at(-1)!.id;
    yield rows.filter((row) => row.time < from && (row.closed_at === null || row.closed_at > from));
  }
  const usage = db.query(
    `SELECT e.id, e.time, c.closed_at, e.value FROM usage_evidence e
     LEFT JOIN usage_connections c USING(id) WHERE (e.time,e.id)>(?,?)
     ORDER BY e.time,e.id LIMIT 256`,
  );
  let time = from;
  id = '';
  for (;;) {
    const rows = usage.all(time, id) as CostRow[];
    if (!rows.length) break;
    ({ time, id } = rows.at(-1)!);
    yield rows;
  }
}
