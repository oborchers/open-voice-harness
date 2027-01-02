import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { close, frameOn, type Camera, type Size } from './camera';
import {
  areaKey,
  arrange,
  empty,
  laneKey,
  lanesAcross,
  layOut,
  tile,
  type Layout,
  type Lying,
  type Rect,
  type Shape,
} from './fields';

/** How far away the user looks from, beyond the card and the workbench. */
export type Level = 'topic' | 'area' | 'all';

/** The area, and with a topic the lane, that a far look is about. */
export interface Spot {
  area?: string | undefined;
  topic?: string | undefined;
}

export interface Look {
  level: Level;
  spot: Spot | undefined;
}

/** How large each far look draws the world at most. */
const most: Record<Level, number> = { topic: 1.6, area: 1.4, all: 1.3 };

/** The part of the world that a look frames. */
function framed({ level, spot }: Look, layout: Layout): Rect {
  const everything = { x: 0, y: 0, ...layout.size };
  if (level === 'all' || !spot) return everything;
  const area = layout.areas.find((one) => one.key === areaKey(spot.area));
  if (!area || level === 'area') return area?.rect ?? everything;
  const key = laneKey({ area: spot.area, topic: spot.topic ?? '' });
  return area.lanes.find((lane) => lane.key === key)?.rect ?? area.rect;
}

/** The size of the stage, which the cameras are made for. */
function useStageSize(): [RefObject<HTMLDivElement | null>, Size] {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = element;
      setSize((held) => (held.w === w && held.h === h ? held : { w, h }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return [stage, size];
}

interface Kept {
  shape: Shape;
  /** The look and size that the camera was made for. */
  ride: string;
  camera: Camera;
}

const rest: Camera = { x: 0, y: 0, k: 1 };

/**
 * The world and its camera. The camera moves only for a ride of the user: what arrives while they
 * look changes numbers and fills free places, and moves neither a tile nor the view.
 */
export function useFar(things: readonly Lying[], shown: string | undefined) {
  const [look, setLook] = useState<Look>();
  const [stage, size] = useStageSize();
  // The kind of screen is taken once, when the page is opened.
  const [across] = useState(() => lanesAcross({ w: window.innerWidth, h: window.innerHeight }));
  const [kept, setKept] = useState<Kept>({ shape: empty, ride: '', camera: rest });
  const ride = look ? JSON.stringify([look, size]) : '';
  const riding = ride !== kept.ride;
  const shape = arrange(kept.shape, things, { watched: !!look && !riding, across });
  const layout = layOut(shape, things);
  // Before the stage is measured there is nothing to frame on it.
  const camera =
    riding && look && size.w ? frameOn(framed(look, layout), size, most[look.level]) : kept.camera;
  if (riding || JSON.stringify(shape) !== JSON.stringify(kept.shape))
    setKept({ shape, ride, camera });
  // The card stands where its tile is; without one, in the middle of the world.
  const home = (shown && layout.tiles.get(shown)) || {
    x: layout.size.w / 2 - tile.w / 2,
    y: 0,
    ...tile,
  };
  const at = size.w && home.w ? close(home, size) : rest;
  return { look, ride: setLook, layout, camera, at, stage, size };
}

export type Far = ReturnType<typeof useFar>;
