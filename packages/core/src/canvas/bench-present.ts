/** The workbench as a model and a screen read it: every window with its place and who put it there. */
import type { CanvasItem, CanvasPart, DatabasePort } from '../contracts';
import { rectAt, viewAt, type BenchWindow, type Workbench } from './bench';
import { describe } from './bench-grid';
import { overlaps } from './grid';
import type { Item } from './items';
import type { Author, Change } from './log';
import type { QuestionPartTitle } from './ports';
import { presentItem, type Presentation } from './present';

const arranged: ReadonlySet<Change['property']> = new Set(['place', 'size', 'shelved']);

const keyOf = (item: string, part = '') => `${item} ${part}`;

/** The sender that last placed, sized or brought each window. None for the user and OVH. */
function authors(db: DatabasePort, folder: string): Map<string, string | undefined> {
  const rows = db
    .query(
      `SELECT author,changes FROM canvas_commands WHERE folder=? AND undone_by IS NULL
        AND action NOT IN ('undo','redo') AND json_extract(input,'$.class')='bench' ORDER BY seq`,
    )
    .all(folder) as { author: string; changes: string }[];
  const last = new Map<string, string | undefined>();
  for (const row of rows) {
    const { user, name } = JSON.parse(row.author) as Author;
    for (const change of JSON.parse(row.changes) as Change[])
      if (change.class === 'bench' && arranged.has(change.property))
        last.set(keyOf(change.item, change.part), user ? undefined : name);
  }
  return last;
}

export interface BenchContext extends Presentation {
  db: DatabasePort;
  folder: string;
  bench: Workbench;
  parts: (ref: string) => readonly QuestionPartTitle[];
}

function partOf(window: BenchWindow, named: QuestionPartTitle, by?: string): CanvasPart {
  const { x, y, w, h } = rectAt(window)!;
  const { z, shelved, folded, zoom } = viewAt(window)!;
  const { part, title, letter } = named;
  const { number } = window.item;
  return {
    part,
    title,
    ...(!window.part && number !== null && { number }),
    ...(letter && { letter }),
    ...{ x, y, w, h, z, away: shelved, folded, zoom },
    ...(!shelved && describe({ x, y, w, h })),
    ...(by && { by }),
  };
}

/** The numbered window in front that covers part of this one, the frontmost one. */
function covering(windows: readonly BenchWindow[], own: BenchWindow) {
  const rect = rectAt(own)!;
  const { z } = viewAt(own)!;
  return windows
    .filter((other) => !other.part && viewAt(other)!.z > z && overlaps(rect, rectAt(other)!))
    .sort((a, b) => viewAt(b)!.z - viewAt(a)!.z)[0]?.item.number;
}

/** Items with their windows on the workbench. The question there lists its parts. */
export function presentBench(context: BenchContext, items: readonly Item[]): CanvasItem[] {
  const { bench, db, folder } = context;
  const last = authors(db, folder);
  const windows = bench.windows();
  const question = bench.question();
  return items.map((item) => {
    const own = { item, part: '' };
    const shown = windows.some((window) => window.item === item && !window.part);
    const { views, ...base } = presentItem(context, item);
    const by = last.get(keyOf(item.id));
    const front = shown ? covering(windows, own) : undefined;
    const parts = (item === question ? context.parts(item.ref) : []).flatMap((named) => {
      // What lies there as an item of its own is named here too, with its number and place.
      const window = bench.standIn({ item, part: named.part });
      if (!rectAt(window)) return [];
      return [partOf(window, named, last.get(keyOf(window.item.id, window.part)))];
    });
    return {
      ...base,
      views: views.map((view) => (view.class === 'bench' && by ? { ...view, by } : view)),
      ...(shown && describe(rectAt(own)!)),
      ...(front != null && { covered_by: front }),
      ...(parts.length && { parts }),
    };
  });
}
