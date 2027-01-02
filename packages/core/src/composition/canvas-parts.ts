import { basisParts, type DatabasePort, type Decision } from '../contracts';
import type { CanvasPorts } from '../canvas';
import { canvasSubject } from './canvas-subjects';

const own: Record<string, string> = {
  reply: 'Reply',
  facts: 'Facts',
  context: 'Context',
  approval: 'Approval',
};

/** The decision that a reference stands for now: itself, or the member of a series that waits. */
function current(db: DatabasePort, folder: string, ref: string): string | undefined {
  if (/^(art|doc|upl)_/.test(ref)) return;
  const found = db
    .query(
      `SELECT id FROM decisions
      WHERE folder=?1 AND (id=?2 OR series_key || coalesce('#' || series_edition,'')=?2)
      ORDER BY state NOT IN ('open','clarifying'), position, created_at LIMIT 1`,
    )
    .get(folder, ref) as { id: string } | null;
  return found?.id;
}

/** The files that a sheet shows under its text, which are windows of their own. */
function filesOf(db: DatabasePort, folder: string, ref: string): string[] {
  if (!ref.startsWith('doc_')) return [];
  const rows = db
    .query(
      `SELECT r.value AS ref FROM documents d, json_each(d.value,'$.refs') r
      WHERE d.folder=? AND d.id=? AND substr(r.value,1,4)='upl_'`,
    )
    .all(folder, ref) as { ref: string }[];
  return rows.map((row) => row.ref);
}

/** The parts of the question that a reference names, with what a model calls each of them. */
export function canvasParts(
  db: DatabasePort,
  read: (folder: string, id: string) => Decision,
): CanvasPorts['parts'] {
  return (folder, ref) => {
    const id = current(db, folder, ref);
    if (!id) return [];
    const title = (part: string) =>
      own[part] ?? (canvasSubject(db, folder, part)?.title || 'Attachment');
    return basisParts(read(folder, id)).flatMap(({ part, letter }) => [
      { part, title: title(part), ...(letter && { letter }) },
      ...filesOf(db, folder, part).map((file) => ({ part: file, title: 'Attachment' })),
    ]);
  };
}
