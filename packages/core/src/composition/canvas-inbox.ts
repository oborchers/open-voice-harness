import type { Artifact, DatabasePort } from '../contracts';
import type { Canvas } from '../canvas';

interface Inbox {
  db: DatabasePort;
  canvas: Canvas;
  announce: (folder: string, refs: string[]) => void;
}

/** The item of the canvas, not of the inbox, that shows a reference. */
function shownItem(db: DatabasePort, folder: string, ref: string): string | undefined {
  const row = db
    .query(
      `SELECT id FROM canvas_items WHERE folder=? AND ref=? AND on_canvas=1 AND released_at IS NULL`,
    )
    .get(folder, ref) as { id: string } | null;
  return row?.id;
}

/**
 * A new artifact waits in the inbox. A change of one on the canvas is announced for the folder,
 * because a screen ignores the events of conversations that it does not show.
 */
export function artifactStored(
  { db, canvas, announce }: Inbox,
  folder: string,
  prior: Artifact | undefined,
  next: Artifact,
): void {
  const { kind, name } = next.data.changedBy;
  if (!prior) {
    canvas.receive(folder, { principal: name ?? kind }, next.id);
    return;
  }
  if (prior.data.updatedAt === next.data.updatedAt) return;
  const item = shownItem(db, folder, next.id);
  if (item) announce(folder, [item]);
}
