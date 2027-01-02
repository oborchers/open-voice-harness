import type { Artifact, DatabasePort, DecisionState } from '../contracts';
import type { Canvas, PublishedSheet } from '../canvas';
import { refOf, type DecisionRow } from '../decision';
import { waits } from './canvas-subjects';

interface Inbox {
  db: DatabasePort;
  canvas: Canvas;
  announce: (folder: string, refs: string[]) => void;
  /** Takes the screen of the running call to a text. */
  present: (folder: string, ref: string) => void;
}

/** The item of the canvas or the workbench, not of the inbox, that shows a reference. */
function shownItem(db: DatabasePort, folder: string, ref: string): string | undefined {
  const row = db
    .query(
      `SELECT id FROM canvas_items i WHERE folder=? AND ref=? AND released_at IS NULL
        AND (on_canvas=1 OR EXISTS (SELECT 1 FROM canvas_views v
          WHERE v.item_id=i.id AND v.class='bench' AND v.shelved=0))`,
    )
    .get(folder, ref) as { id: string } | null;
  return row?.id;
}

/**
 * A new artifact waits in the inbox. A change of one on the canvas is announced for the folder,
 * because a screen ignores the events of conversations that it does not show. A text that the
 * user starts, and one that the model writes while its call runs, lies on the workbench as well.
 * A new one of the model is shown there.
 */
export function artifactStored(
  { db, canvas, announce, present }: Inbox,
  { folder, called }: { folder: string; called: boolean },
  prior: Artifact | undefined,
  next: Artifact,
): void {
  const { kind, name } = next.data.changedBy;
  const written = prior?.data.revision !== next.data.revision;
  if (!prior) canvas.receive(folder, { principal: name ?? kind }, next.id);
  if (!written) return;
  const dictated = called && kind === 'model';
  if (!next.data.file && (dictated || (!prior && kind === 'user'))) {
    // A text from before the preview gets its number now.
    canvas.receive(folder, { principal: kind }, next.id);
    canvas.lay(folder, next.id);
    if (!prior && dictated) present(folder, next.id);
  }
  if (!prior) return;
  const item = shownItem(db, folder, next.id);
  if (item) announce(folder, [item]);
}

/**
 * A new issue of a series takes over the item of the one that it replaces, and with it its number
 * and place. Without one it waits in the inbox. A sheet that is only a basis has no item.
 */
export function documentPublished(
  { canvas }: Inbox,
  { folder, id, principal, sender, basis }: PublishedSheet,
  replaced: string | undefined,
  receiving: boolean,
): void {
  const from = { principal, name: sender };
  if (basis) {
    if (replaced) canvas.release(folder, replaced);
    return;
  }
  if (replaced) canvas.replace(folder, from, replaced, id);
  if (receiving) canvas.receive(folder, from, id);
  canvas.follow(folder, from, id);
}

/** A decision in one of these states asks for nothing any more. */
const finished: readonly DecisionState[] = ['done', 'failed', 'closed'];

/**
 * Whether the decision newly wants the user: it is new, asks another question, is open again or
 * takes another answer after it was finished. Any other change leaves a closed window closed.
 */
const asksAgain = (prior: DecisionRow | undefined, next: DecisionRow): boolean =>
  !prior ||
  refOf(prior) !== refOf(next) ||
  prior.revision !== next.revision ||
  finished.includes(prior.state) ||
  (next.state === 'open' && prior.state !== 'open');

/** Whether anything under a reference waited for the user before this change. */
function waited(
  db: DatabasePort,
  prior: DecisionRow | undefined,
  { folder, id }: DecisionRow,
  ref: string,
): boolean {
  if (prior && waits(prior.state)) return true;
  return !!db
    .query(
      `SELECT 1 FROM decisions
      WHERE folder=? AND coalesce(series_key || coalesce('#' || series_edition,''),id)=?
      AND id<>? AND state IN ('open','clarifying')`,
    )
    .get(folder, ref, id);
}

/** Takes a reference off the canvas once every decision under it is finished or gone. */
function settle({ db, canvas }: Inbox, folder: string, ref: string): void {
  const waiting = db
    .query(
      `SELECT 1 FROM decisions
      WHERE folder=? AND coalesce(series_key || coalesce('#' || series_edition,''),id)=?
      AND state NOT IN (SELECT value FROM json_each(?))`,
    )
    .get(folder, ref, JSON.stringify(finished));
  if (!waiting) canvas.release(folder, ref);
}

function onBench(db: DatabasePort, folder: string, ref: string): boolean {
  return !!db
    .query(
      `SELECT 1 FROM canvas_items i JOIN canvas_views v ON v.item_id=i.id
      WHERE i.folder=? AND i.ref=? AND i.released_at IS NULL
        AND v.class='bench' AND v.part='' AND v.shelved=0`,
    )
    .get(folder, ref);
}

/**
 * A sheet that a decision names shows beside its question and not as an item of its own. One that
 * was laid on the workbench stays there.
 */
function takeSheets({ db, canvas }: Inbox, { folder, value }: DecisionRow): void {
  const { refs = [], options = [] } = value.content;
  const named = [...refs, ...options.map(({ ref }) => ref ?? '')];
  for (const ref of named.filter((ref) => ref.startsWith('doc_'))) {
    const own = db
      .query(
        `SELECT 1 FROM documents WHERE folder=? AND id=? AND json_extract(value,'$.principal')=?`,
      )
      .get(folder, ref, value.principal);
    if (own && !onBench(db, folder, ref)) canvas.release(folder, ref);
  }
}

/** Keeps the canvas in step with a stored decision. `receiving` is the canvas preview. */
export function decisionStored(
  inbox: Inbox,
  prior: DecisionRow | undefined,
  next: DecisionRow,
  receiving: boolean,
): void {
  const { folder, value } = next;
  const ref = refOf(next);
  takeSheets(inbox, next);
  const from = { principal: value.principal, name: value.content.sender };
  if (prior && refOf(prior) !== ref) {
    settle(inbox, folder, refOf(prior));
    // A series that lost a decision may stand in another topic now.
    inbox.canvas.follow(folder, from, refOf(prior));
  }
  if (finished.includes(next.state)) settle(inbox, folder, ref);
  else if (receiving && asksAgain(prior, next)) inbox.canvas.receive(folder, from, ref);
  const back = waits(next.state) && !waited(inbox.db, prior, next, ref);
  inbox.canvas.follow(folder, from, ref, back);
}
