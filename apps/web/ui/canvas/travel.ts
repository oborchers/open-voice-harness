import type { Decision, Document as Sheet } from '@ovh/core/contracts';
import { useEffect, type RefObject } from 'react';
import type { Scope } from './scope';
import type { BenchStore } from './use-bench';
import { dragging } from './use-drag';
import type { Far, Level, Look, Spot } from './use-far';
import type { Stack } from './use-stack';

/** Where the user looks from: the card, its parts on the workbench, or from afar. */
export type Distance = 'card' | 'bench' | Level;

const distances: Distance[] = ['card', 'bench', 'topic', 'area', 'all'];

/** The part of the stack that a look is about, among so many areas. */
export function partOf({ level, spot }: Look, areas: number): Scope | undefined {
  if (level === 'all' || !spot) return;
  if (level === 'topic') return { area: spot.area, topic: spot.topic ?? '' };
  if (spot.area !== undefined) return { area: spot.area };
  // "Other" is a part only beside areas. Alone it is everything.
  return areas > 1 ? {} : undefined;
}

/** How far to look from at a part of the stack. */
const lookOf = (part: Scope | undefined): Look => {
  if (!part) return { level: 'all', spot: undefined };
  return { level: part.topic === undefined ? 'area' : 'topic', spot: part };
};

interface Travelling {
  stack: Stack;
  far: Far;
  bench: BenchStore;
  /** The question or sheet whose card is shown. */
  shown: Decision | Sheet | undefined;
  /** Where what the card shows lies, if it lies anywhere. */
  there: Spot | undefined;
}

const question = (shown: Travelling['shown']) =>
  shown && 'revision' in shown && 'state' in shown && 'content' in shown ? shown.id : undefined;

/** Which distances there are from here, and the rides between them. */
export function travel({ stack, far, bench, shown, there }: Travelling) {
  const id = stack.listed ? undefined : question(shown);
  const here = far.look?.spot ?? there;
  const at: Distance = far.look?.level ?? (id && bench.on(id) ? 'bench' : 'card');
  const open: Record<Distance, boolean> = {
    card: true,
    bench: !!id,
    topic: !!here && here.topic !== undefined,
    area: !!here && (here.area !== undefined || far.areas > 1),
    all: far.areas > 0,
  };
  /** From close up to what the sidebar has chosen; of a part that is done, to everything. */
  const overview = () => {
    const part = stack.scope;
    stack.list(false);
    far.ride(lookOf(part && stack.countIn(part) ? part : undefined));
  };
  const to = (distance: Distance, spot: Spot | undefined = here) => {
    if (distance === 'card' || distance === 'bench') {
      if (id) bench.show(id, distance === 'bench');
      return far.ride(undefined);
    }
    stack.list(false);
    far.ride({ level: distance, spot });
  };
  /** One step closer or farther, as two fingers ask for it. Closer leads to what they are on. */
  const step = (closer: boolean, over: Spot | undefined) => {
    const next = distances.filter((one) => one === at || open[one]);
    const found = next[next.indexOf(at) + (closer ? -1 : 1)];
    if (found) to(found, (closer && over) || here);
  };
  /** Walks through one part. From afar the view rides there; close up it stays on the card. */
  const choose = (part: Scope | undefined) => {
    stack.narrowTo(part);
    if (far.look) far.ride(lookOf(part));
  };
  /** Walks through what the far look is about, card by card. */
  const work = (part: Scope | undefined) => {
    stack.narrowTo(part);
    far.ride(undefined);
  };
  /** Opens the card of a tile. */
  const card = (chosen: string) => {
    stack.open(chosen);
    far.ride(undefined);
  };
  return { at, open, to, step, overview, choose, work, card };
}
export type Travel = ReturnType<typeof travel>;

/** A field has an undo of its own, also while it is empty: it brings back what was deleted. */
const inField = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.('input, textarea, select, [contenteditable]');

/** From afar, Cmd or Ctrl and Z take back the last arrangement of the user. */
export function useUndoKey(
  root: RefObject<HTMLElement | null>,
  undo: (() => void) | undefined,
): void {
  useEffect(() => {
    const page = root.current?.ownerDocument;
    if (!page || !undo) return;
    const press = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey || inField(event.target) || dragging()) return;
      event.preventDefault();
      undo();
    };
    page.addEventListener('keydown', press);
    return () => page.removeEventListener('keydown', press);
  }, [root, undo]);
}
