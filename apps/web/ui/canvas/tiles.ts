import {
  topicKey,
  type CanvasResult,
  type Decision,
  type Document as Sheet,
} from '@ovh/core/contracts';
import type { Lying } from './fields';
import { letter, needsAnswer, overdue, stamp, type Lists } from './model';
import type { Placed } from './scope';

/** One thing as it shows from afar: where it lies and what its tile says. */
export interface Tile extends Lying {
  /** The card that a press on the tile opens. */
  open: string;
  /** The item of the canvas, which a drag moves. Absent until the canvas listed it. */
  item?: number | undefined;
  number?: number | undefined;
  title: string;
  note: string | undefined;
  /** How many of its questions wait for the user. A tile with none only lies there. */
  waiting: number;
  late?: boolean | undefined;
}

export interface Source {
  lists: Lists | undefined;
  sheets: readonly Sheet[];
  canvas: CanvasResult | undefined;
  placeOf: (id: string) => Placed | undefined;
  now: number;
}

/**
 * The name under which the canvas shows a question or a sheet, and so the one of its tile: an
 * edition of a series is one.
 */
export function tileId(shown: Decision | Sheet): string {
  const series = 'content' in shown ? shown.content.series : undefined;
  return series ? `${series.key}#${series.edition}` : shown.id;
}

function recommended({ content }: Decision): string | undefined {
  const options = content.options ?? [];
  const at = options.findIndex(({ id }) => id === content.recommended);
  if (at < 0 || content.form === 'approval') return;
  return `Recommended: ${letter(at)} ${options[at]!.label}`;
}

/** The one line under the title. */
function noteOf(decision: Decision, now: number): string | undefined {
  if (decision.state === 'clarifying') return 'You asked back';
  if (!needsAnswer(decision, now)) return 'Later';
  const { deadline } = decision.content;
  if (!deadline) return recommended(decision);
  return `${overdue(decision, now) ? 'Overdue since' : 'Due'} ${stamp(deadline)}`;
}

function titleOf({ content }: Decision, members: number): string {
  const { series, question } = content;
  if (!series) return question;
  return `${series.title ?? question} (${members})`;
}

type ItemOf = (ref: string) => CanvasResult['items'][number] | undefined;

/** Where the canvas has put an item, if it has a place there. */
function placed(item: ReturnType<ItemOf>) {
  const view = item?.views.find((one) => one.class === 'desk');
  const place = view?.x === undefined || view.shelved ? undefined : { x: view.x, y: view.y! };
  return { item: item?.number, place };
}

/**
 * The listed questions by their tile. An edition of a series is one tile, also when its members
 * stand in different lists.
 */
function byTile({ toDecide, asked, later }: Lists): Decision[][] {
  const groups = new Map<string, Decision[]>();
  for (const { members } of [...toDecide, ...asked, ...later])
    for (const one of members) groups.set(tileId(one), [...(groups.get(tileId(one)) ?? []), one]);
  return [...groups.values()];
}

function questionTile(members: Decision[], item: ItemOf, { placeOf, now }: Source): Tile {
  const first = members.find((one) => needsAnswer(one, now)) ?? members[0]!;
  const ref = tileId(first);
  const found = item(ref);
  // The canvas keeps an edition of a series in the topic that it was first named with, also after
  // that question is answered, so its tile never changes the lane.
  const stands =
    first.content.series && found
      ? { area: found.area, topic: found.topic ?? '' }
      : placeOf(first.id);
  return {
    id: ref,
    open: first.id,
    area: undefined,
    topic: '',
    ...stands,
    ...placed(found),
    number: found?.number ?? first.number,
    title: titleOf(first, members.length),
    note: noteOf(first, now),
    waiting: members.filter((one) => needsAnswer(one, now)).length,
    late: overdue(first, now),
  };
}

function sheetTile(sheet: Sheet, item: ItemOf, { placeOf }: Source): Tile {
  const found = item(sheet.id);
  return {
    id: sheet.id,
    open: sheet.id,
    area: undefined,
    topic: '',
    ...placeOf(sheet.id),
    ...placed(found),
    number: found?.number,
    title: sheet.title,
    note: 'To read',
    waiting: 1,
  };
}

/** The topics of the canvas in the order of their first use, which the lanes follow. */
function byTopic(canvas: CanvasResult | undefined) {
  const order = new Map(canvas?.topics?.map(({ topic }, at) => [topicKey(topic), at]));
  return (a: Tile, b: Tile) =>
    (order.get(topicKey(a.topic)) ?? order.size) - (order.get(topicKey(b.topic)) ?? order.size);
}

/** What lies on the canvas: every question that is not answered, and every sheet to read. */
export function tilesOf(source: Source): Tile[] {
  const { lists, sheets, canvas } = source;
  const items = new Map(canvas?.items.map((one) => [one.ref, one]));
  const item: ItemOf = (ref) => items.get(ref);
  const questions = (lists ? byTile(lists) : []).map((members) => ({
    tile: questionTile(members, item, source),
    at: members.map(({ created_at }) => created_at).sort()[0]!,
  }));
  const tiles = [
    ...questions,
    ...sheets.map((sheet) => ({ tile: sheetTile(sheet, item, source), at: sheet.created_at })),
  ];
  tiles.sort((a, b) => a.at.localeCompare(b.at));
  return tiles.map(({ tile }) => tile).sort(byTopic(canvas));
}
