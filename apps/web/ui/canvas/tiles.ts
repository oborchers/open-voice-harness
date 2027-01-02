import {
  topicKey,
  type CanvasResult,
  type CanvasSent,
  type Decision,
  type Document as Sheet,
} from '@ovh/core/contracts';
import { laneKey, type Lying } from './fields';
import { tallness } from './window-size';
import { letter, needsAnswer, overdue, referenced, senderName, stamp, type Lists } from './model';
import type { Placed } from './scope';

/** What a window shows below its words: referenced things, facts or the beginning of a text. */
interface Basis {
  refs: string[];
  facts?: { label: string; value: string }[] | undefined;
  text?: string | undefined;
}

/** One thing as it shows from afar: where it lies and what its window shows. */
export interface Tile extends Lying {
  /** The card that a press on the window opens. */
  open: string;
  /** The item of the canvas, which a drag moves. Absent until the canvas listed it. */
  item?: number | undefined;
  number?: number | undefined;
  /**
   * A question waits for an answer, a sheet to be read; a text of a conversation and a dropped
   * file only lie there.
   */
  kind: 'question' | 'sheet' | 'text' | 'file';
  /** What became of the last order that names it. */
  sent?: CanvasSent | undefined;
  title: string;
  /** Who brought it. */
  sender?: string | undefined;
  note: string | undefined;
  recommendation?: string | undefined;
  options?: { label: string; recommended: boolean }[] | undefined;
  basis: Basis;
  /** How many of its questions wait for the user. A window with none only lies there. */
  waiting: number;
  late?: boolean | undefined;
  /** An older text of its topic, which shows only when the user looks at the topic. */
  older?: boolean | undefined;
  /** With a newest text: how many older ones its topic holds. */
  more?: number | undefined;
}

export interface Source {
  lists: Lists | undefined;
  sheets: readonly Sheet[];
  canvas: CanvasResult | undefined;
  placeOf: (id: string) => Placed | undefined;
  now: number;
}

/** How many texts of a topic lie beside what waits. The others show with the topic alone. */
const newest = 3;

/**
 * The name under which the canvas shows a question or a sheet, and so the one of its window: an
 * edition of a series is one.
 */
export function tileId(shown: Decision | Sheet): string {
  const series = 'content' in shown ? shown.content.series : undefined;
  return series ? `${series.key}#${series.edition}` : shown.id;
}

const shownRef = /^(art|upl|doc)_/;

function basisOf({ content }: Decision): Basis {
  const refs = referenced(content)
    .map(({ id }) => id)
    .filter((id) => shownRef.test(id));
  const { details = [], approval, context } = content;
  if (approval) {
    const facts = approval.details ?? [];
    return { refs, text: approval.text, ...(facts.length && { facts: [...facts] }) };
  }
  return { refs, ...(details.length ? { facts: [...details] } : { text: context }) };
}

/** Until when a question waits, or why it only lies there. */
function noteOf(decision: Decision, now: number): string | undefined {
  if (decision.state === 'clarifying') return 'You asked back';
  if (!needsAnswer(decision, now)) return 'Later';
  const { deadline } = decision.content;
  if (!deadline) return;
  return `${overdue(decision, now) ? 'Overdue since' : 'Due'} ${stamp(deadline)}`;
}

function titleOf({ content }: Decision, members: number): string {
  const { series, question } = content;
  if (!series) return question;
  return `${series.title ?? question} (${members})`;
}

const choices = ({ content }: Decision) =>
  content.options?.map(({ id, label }, at) => ({
    label: `${letter(at)} ${label}`,
    recommended: content.form !== 'approval' && id === content.recommended,
  }));

type ItemOf = (ref: string) => CanvasResult['items'][number] | undefined;

/** Where the canvas has put an item, if it has a place there. */
function placed(item: ReturnType<ItemOf>) {
  const view = item?.views.find((one) => one.class === 'desk');
  const place = view?.x === undefined || view.shelved ? undefined : { x: view.x, y: view.y! };
  return { item: item?.number, place, sent: item?.sent };
}

/**
 * The listed questions by their window. An edition of a series is one, also when its members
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
  // that question is answered, so its window never changes the place.
  const stands =
    first.content.series && found
      ? { area: found.area, topic: found.topic ?? '' }
      : placeOf(first.id);
  const basis = basisOf(first);
  return {
    id: ref,
    open: first.id,
    area: undefined,
    topic: '',
    ...stands,
    ...placed(found),
    number: found?.number ?? first.number,
    kind: 'question',
    title: titleOf(first, members.length),
    sender: senderName(first),
    note: noteOf(first, now),
    recommendation: first.content.recommendation,
    options: choices(first),
    basis,
    tall: tallness({
      question: titleOf(first, members.length),
      recommendation: first.content.recommendation,
      options: choices(first),
      facts: basis.facts,
      text: basis.text,
      shown: basis.refs.length,
    }),
    waiting: members.filter((one) => needsAnswer(one, now)).length,
    late: overdue(first, now),
  };
}

function sheetTile(sheet: Sheet, item: ItemOf, { placeOf }: Source): Tile {
  const found = item(sheet.id);
  const basis = { refs: sheet.refs.filter((id) => shownRef.test(id)), text: sheet.text };
  return {
    id: sheet.id,
    open: sheet.id,
    area: undefined,
    topic: '',
    ...placeOf(sheet.id),
    ...placed(found),
    number: found?.number,
    kind: 'sheet',
    title: sheet.title,
    sender: sheet.sender,
    note: 'To read',
    basis,
    tall: tallness({ text: sheet.text, shown: 0 }),
    waiting: 1,
  };
}

/**
 * The texts of conversations that have a topic, newest first: their IDs are in the order in which
 * they were made. What a question or sheet already shows is not shown twice.
 */
function textTiles(canvas: CanvasResult | undefined, shown: ReadonlySet<string>): Tile[] {
  const texts = (canvas?.items ?? [])
    .filter((one) => one.kind === 'artifact' && one.topic && !shown.has(one.ref))
    .sort((a, b) => b.ref.localeCompare(a.ref));
  const tiles = texts.map((one): Tile => ({
    id: one.ref,
    open: one.ref,
    area: one.area,
    topic: one.topic!,
    ...placed(one),
    number: one.number,
    kind: 'text',
    title: one.title,
    sender: one.sender,
    note: undefined,
    basis: { refs: [one.ref] },
    tall: tallness({ shown: 1 }),
    waiting: 0,
  }));
  const lanes = new Map<string, Tile[]>();
  for (const one of tiles) lanes.set(laneKey(one), [...(lanes.get(laneKey(one)) ?? []), one]);
  for (const lane of lanes.values()) {
    for (const one of lane.slice(newest)) one.older = true;
    if (lane.length > newest) lane[0]!.more = lane.length - newest;
  }
  return tiles;
}

/** The files that the user dropped or a sender laid there, unless a question or sheet shows them. */
function fileTiles(canvas: CanvasResult | undefined, shown: ReadonlySet<string>): Tile[] {
  return (canvas?.items ?? [])
    .filter((one) => one.kind === 'file' && one.on_canvas && !shown.has(one.ref))
    .map((one): Tile => ({
      id: one.ref,
      open: one.ref,
      area: one.area,
      topic: one.topic ?? '',
      ...placed(one),
      number: one.number,
      kind: 'file',
      title: one.title,
      sender: one.sender,
      note: undefined,
      basis: { refs: [one.ref] },
      tall: tallness({ shown: 1 }),
      waiting: 0,
    }));
}

/** The topics of the canvas in the order of their first use, which the fields follow. */
function byTopic(canvas: CanvasResult | undefined) {
  const order = new Map(canvas?.topics?.map(({ topic }, at) => [topicKey(topic), at]));
  return (a: Tile, b: Tile) =>
    (order.get(topicKey(a.topic)) ?? order.size) - (order.get(topicKey(b.topic)) ?? order.size);
}

/** What lies on the canvas: what is not answered, what is to read and the texts of the topics. */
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
  const shown = new Set(tiles.flatMap(({ tile }) => tile.basis.refs));
  const lying = [...textTiles(canvas, shown), ...fileTiles(canvas, shown)];
  return [...tiles.map(({ tile }) => tile), ...lying].sort(byTopic(canvas));
}
