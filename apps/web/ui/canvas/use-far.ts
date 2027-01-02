import { useLayoutEffect, useState } from 'react';
import { close, type Camera } from './camera';
import { areaKey, keep, type Focus, type Layout, type Rect, type Size } from './fields';
import type { Tile } from './tiles';

/** How far away the user looks from, beyond the card and the workbench. */
export type Level = Focus['level'];

/** The area, and with a topic the topic, that a far look is about. */
export type Spot = NonNullable<Focus['spot']>;

export type Look = Focus;

const everything: Look = { level: 'all' };

const nameOf = ({ level, spot }: Look) =>
  JSON.stringify([level, spot && level !== 'all' ? areaKey(spot.area) : '', spot?.topic]);

/** What a look can show: older texts only with their topic alone. */
export const showable = (tiles: readonly Tile[], { level }: Look): Tile[] =>
  tiles.filter((tile) => level === 'topic' || !tile.older);

/** The stage and its size, which the layouts are made for. A narrow window has no stage. */
function useStage() {
  const [element, stage] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = element;
      setSize((held) => (held.w === w && held.h === h ? held : { w, h }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [element]);
  return { element, stage, size };
}

interface Kept {
  /** The layout of each look that was taken, so that it is the same the next time. */
  layouts: Record<string, Layout>;
  /** The look that was taken last, which the card lies in. */
  look: Look;
  /** The look and size of the last render: another one is a ride. */
  ride: string;
}

const rest: Camera = { x: 0, y: 0, k: 1 };

/**
 * The layout of a look. It is made once and kept: while the user looks at it nothing moves, and
 * it is made anew only before a ride to it, when something has no place in it yet.
 */
function useLayouts(tiles: readonly Tile[], look: Look | undefined, size: Size) {
  const [kept, setKept] = useState<Kept>({ layouts: {}, look: everything, ride: '' });
  const taken = look ?? kept.look;
  const name = nameOf(taken);
  const ride = look ? JSON.stringify([name, size]) : '';
  const watched = !!look && ride === kept.ride;
  const held = kept.layouts[name];
  const fresh = keep(held, showable(tiles, taken), size, taken, watched);
  // The whole world, which says where the other windows are while one part fills the stage.
  const whole = showable(tiles, everything);
  const world =
    name === nameOf(everything)
      ? fresh
      : keep(kept.layouts[nameOf(everything)], whole, size, everything, true);
  if (ride !== kept.ride || fresh !== held)
    setKept({ layouts: { ...kept.layouts, [name]: fresh }, look: taken, ride });
  return { layout: fresh, world };
}

/** Where the card stands: on its window, and without one in the middle of the stage. */
const home = (rect: Rect | undefined, { w, h }: Size): Rect =>
  rect ?? { x: w * 0.4, y: h * 0.4, w: w * 0.2, h: h * 0.2 };

/**
 * The looks from afar and the place of the card in them. The layers move only for a ride of the
 * user: what arrives while they look changes numbers and moves neither a window nor the view.
 */
export function useFar(tiles: readonly Tile[], shown: string | undefined) {
  const [look, setLook] = useState<Look>();
  const { element, stage, size } = useStage();
  const { layout, world } = useLayouts(tiles, look, size);
  /* Windows are filled once the user has looked from afar, and load nothing before that. */
  const [seen, setSeen] = useState(false);
  if (look && !seen) setSeen(true);
  const at = size.w ? close(home(shown ? layout.windows.get(shown) : undefined, size), size) : rest;
  const areas = new Set(tiles.map((tile) => areaKey(tile.area))).size;
  return { look, ride: setLook, layout, world, seen, at, areas, element, stage, size };
}

export type Far = ReturnType<typeof useFar>;
