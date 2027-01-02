/**
 * Carrying a window of the overview to the workbench: over the switch it waits a moment and opens
 * the workbench, where it is let go at the wanted place.
 */
import { useEffect, useRef, useState } from 'react';
import type { Ports } from '../hooks';
import { dropped, droppedAt, placeStyle, surface, type Point } from './bench-geometry';
import type { Tile } from './tiles';
import type { Bench } from './use-bench';

/** How long a thing is held over the switch until the workbench opens. */
const holdMs = 400;

/** Where a carried window is: over the switch or over the open workbench. */
type Over = 'switch' | 'surface' | undefined;

interface Held {
  tile: Tile;
  at: Point;
  over: Over;
}

export interface Carry {
  /** Says whether the window left the overview, so that it goes back to its place there. */
  move: (tile: Tile, at: Point) => boolean;
  /** Says whether letting go here was about the workbench. */
  drop: (tile: Tile, at: Point) => boolean;
  cancel: () => void;
}

const inside = (box: DOMRect, { x, y }: Point) =>
  x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/** A question with things to look at is laid out with them, so it takes no single place. */
const asOne = ({ kind, basis }: Tile) =>
  kind === 'question' && !!(basis.refs.length || basis.facts);

/** The point of the surface under a point of the screen. */
export const onSurface = (box: DOMRect, { x, y }: Point) =>
  droppedAt({
    x: ((x - box.left) / (box.width || 1)) * surface.w,
    y: ((y - box.top) / (box.height || 1)) * surface.h,
  });

interface Carrying {
  env: Ports['env'];
  bench: Bench;
  /** The workbench is the view that is shown. */
  shown: boolean;
  root: () => HTMLElement | null;
  stage: () => HTMLElement | null;
  open: () => void;
  leave: () => void;
}

export function useCarry(carrying: Carrying) {
  const { env, shown, stage } = carrying;
  const [held, setHeld] = useState<Held>();
  const opened = useRef(false);
  const latest = useRef(carrying);
  latest.current = carrying;
  const waiting = held?.over === 'switch' && !shown;
  useEffect(() => {
    if (!waiting) return;
    const stop = env.every(holdMs, () => {
      stop();
      opened.current = true;
      latest.current.open();
    });
    return stop;
  }, [waiting, env]);

  // A drag keeps the handlers of the press that started it, so these read what holds now.
  const overAt = (at: Point): Over => {
    const now = latest.current;
    const key = now.root()?.querySelector('[data-bench-switch]');
    if (key && inside(key.getBoundingClientRect(), at)) return 'switch';
    const box = now.stage()?.getBoundingClientRect();
    return now.shown && box && inside(box, at) ? 'surface' : undefined;
  };
  const end = () => {
    opened.current = false;
    setHeld(undefined);
  };
  const carry: Carry = {
    move(tile, at) {
      const over = overAt(at);
      // Above the stage the window would be cut off, so it is carried from there on.
      const box = latest.current.stage()?.getBoundingClientRect();
      const away = !!over || latest.current.shown || (!!box && at.y < box.top);
      setHeld(away ? { tile, at, over } : undefined);
      return away;
    },
    drop(tile, at) {
      const over = overAt(at);
      const { bench, shown: there, stage: on } = latest.current;
      end();
      if (over === 'switch') void bench.lay(tile.id, undefined, tile.title);
      else if (over === 'surface') {
        const box = on()!.getBoundingClientRect();
        void bench.lay(tile.id, asOne(tile) ? undefined : onSurface(box, at), tile.title);
      }
      return !!over || there;
    },
    cancel() {
      if (opened.current) latest.current.leave();
      end();
    },
  };
  const box = held?.over === 'surface' ? stage()?.getBoundingClientRect() : undefined;
  return { carry, held, box };
}

/** What is in the hand while it is away from the overview, and where it would lie. */
export function Carried({ held, box }: Pick<ReturnType<typeof useCarry>, 'held' | 'box'>) {
  if (!held) return null;
  const { tile, at } = held;
  const place = box && placeStyle({ ...onSurface(box, at), ...dropped });
  return (
    <>
      {box && (
        <div
          className="pointer-events-none fixed z-40"
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        >
          <div className="bench-zone" data-preview="" style={place} />
        </div>
      )}
      <div className="carried" style={{ left: at.x, top: at.y }} aria-hidden="true">
        {tile.number && <span className="win-number">{tile.number}</span>}
        <span className="truncate">{tile.title}</span>
      </div>
    </>
  );
}
