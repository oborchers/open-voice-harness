import { aside, areaKey, laneKey, type Layout, type Rect, type TopicHead } from './fields';
import type { Ports } from '../hooks';
import { Ride } from './ride';
import type { Tile } from './tiles';
import { showable, type Far, type Spot } from './use-far';
import { WindowView } from './window-view';

export interface FieldProps {
  ports: Ports;
  far: Far;
  tiles: Tile[];
  /** Rides to the area or topic of a heading. */
  look: (level: 'area' | 'topic', spot: Spot) => void;
  open: (id: string) => void;
  /** Lets two things of one topic trade their places. */
  swap: (tile: Tile, there: Tile) => void;
}

const waiting = (tiles: readonly Tile[]) => tiles.reduce((sum, tile) => sum + tile.waiting, 0);

const heading = (name: string, count: number) => (count ? `${name} · ${count}` : name);

const centre = ({ x, y, w, h }: Rect) => ({ x: x + w / 2, y: y + h / 2 });

/** Drags a window onto another of its topic: the nearest one to where it was let go. */
function dropIn({ swap }: FieldProps, layout: Layout, lane: Tile[], tile: Tile) {
  const others = lane.filter((one) => one !== tile && one.item !== undefined);
  if (tile.item === undefined || !others.length) return;
  return (dx: number, dy: number) => {
    const rect = layout.windows.get(tile.id)!;
    const from = centre(rect);
    const distance = (one: Tile) => {
      const to = centre(layout.windows.get(one.id)!);
      return Math.hypot(from.x + dx - to.x, from.y + dy - to.y);
    };
    const there = [...others].sort((a, b) => distance(a) - distance(b))[0]!;
    // Let go nearer to its own place, the window goes back there.
    if (distance(there) < Math.hypot(dx, dy)) swap(tile, there);
  };
}

/** Every window: where its place is, or beside the stage while one part fills it. */
function Windows(props: FieldProps) {
  const { ports, far, tiles } = props;
  const { layout, world } = far;
  const part = layout.focus.level === 'all' ? undefined : partOfWorld(far);
  const things = showable(tiles, layout.focus).filter((tile) => layout.windows.has(tile.id));
  const lanes = new Map<string, Tile[]>();
  for (const one of things) lanes.set(laneKey(one), [...(lanes.get(laneKey(one)) ?? []), one]);
  const signed = new Set(tiles.flatMap((one) => (one.kind === 'question' ? [one.sender] : [])));
  if (!far.seen) return null;
  return tiles.map((tile) => {
    const placed = layout.windows.get(tile.id);
    const away = part && !placed ? world.windows.get(tile.id) : undefined;
    const rect = placed ?? (away && aside(away, part!, far.size));
    if (!rect) return null;
    const lane = lanes.get(laneKey(tile)) ?? [];
    return (
      <WindowView
        key={tile.id}
        ports={ports}
        tile={tile}
        rect={rect}
        solo={lane.length < 2 && !!tile.topic}
        signed={signed.size > 1}
        zoom={layout.zoom}
        gone={!placed}
        drop={placed ? dropIn(props, layout, lane, tile) : undefined}
        open={() => props.open(tile.open)}
      />
    );
  });
}

/** The box of the whole world that the part in view takes there. */
function partOfWorld({ layout, world }: Far): Rect | undefined {
  const { spot } = layout.focus;
  return world.areas.find((area) => area.key === areaKey(spot?.area))?.rect;
}

function Heading({ head, props }: { head: TopicHead; props: FieldProps }) {
  const inside = props.tiles.filter((tile) => laneKey(tile) === head.lane);
  const { x: left, y: top, w: width, h: height } = head.rect;
  const older = inside.filter((tile) => tile.older).length;
  return (
    <button
      type="button"
      className="field-head field-lane"
      style={{ left, top, width, height }}
      onClick={() => props.look('topic', { area: head.area, topic: head.topic })}
    >
      {heading(head.topic || 'Other', waiting(inside))}
      {props.far.layout.focus.level !== 'topic' && older > 0 && (
        <span className="field-older">+{older} more</span>
      )}
    </button>
  );
}

function Headings(props: FieldProps) {
  const { far, tiles } = props;
  const { areas, heads } = far.layout;
  return (
    <>
      {areas.map((area) => {
        const name = area.name ?? (far.areas > 1 ? 'Other' : '');
        const inside = tiles.filter((tile) => areaKey(tile.area) === area.key);
        const { x: left, y: top, w: width } = area.rect;
        return (
          name && (
            <button
              key={area.key}
              type="button"
              className="field-head field-name"
              style={{ left, top, maxWidth: width }}
              onClick={() => props.look('area', { area: area.name })}
            >
              {heading(name, waiting(inside))}
            </button>
          )
        );
      })}
      {heads.map((head) => (
        <Heading key={head.key} head={head} props={props} />
      ))}
    </>
  );
}

/**
 * The world seen from afar: the areas, their topics and a window for each thing. It lies over the
 * card and moves with it, and while the card is looked at it is out of sight and out of reach.
 */
export function Field(props: FieldProps) {
  const { far } = props;
  return (
    <Ride
      className="field"
      role="region"
      aria-label="Fields"
      data-field={far.look?.level}
      away={!far.look}
      camera={far.look ? undefined : far.at}
    >
      <Headings {...props} />
      <Windows {...props} />
    </Ride>
  );
}
