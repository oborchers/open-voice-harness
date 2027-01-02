import type { CSSProperties } from 'react';
import { transform, type Camera } from './camera';
import { Ride } from './ride';
import {
  alone,
  areaKey,
  laneKey,
  slotAt,
  tile as tileSize,
  type AreaBox,
  type LaneBox,
} from './fields';
import { TileView } from './tile-view';
import type { Tile } from './tiles';
import type { Far, Spot } from './use-far';

export interface FieldProps {
  far: Far;
  tiles: Tile[];
  /** Rides to the area or topic of a heading. */
  look: (level: 'area' | 'topic', spot: Spot) => void;
  open: (id: string) => void;
  lay: (tile: Tile, slots: { from: number; to: number }, there: Tile | undefined) => void;
}

/** Whether a part of the world lies outside what the look is about. */
function outside(far: Far, area: string, lane?: string): boolean {
  const { look } = far;
  if (!look?.spot || look.level === 'all') return false;
  if (area !== areaKey(look.spot.area)) return true;
  const topic = look.level === 'topic' && look.spot.topic !== undefined;
  return topic && !!lane && lane !== laneKey({ area: look.spot.area, topic: look.spot.topic! });
}

/** The size of text on screen for each look, whatever the camera does. */
function textSize({ look, camera }: Far): number {
  if (look?.level === 'topic') return 16;
  if (look?.level === 'area') return 15;
  return Math.max(12, Math.min(15, (tileSize.w * camera.k) / 13));
}

const line = 1.3;

/** How many lines of text a tile of this height holds. */
const linesIn = (height: number, { k }: Camera, text: number) =>
  Math.max(1, Math.floor((height * k - 14) / (text * line)));

const waiting = (tiles: Tile[]) => tiles.reduce((sum, tile) => sum + tile.waiting, 0);

const heading = (name: string, count: number) => (count ? `${name} · ${count}` : name);

const areaName = (area: AreaBox, all: AreaBox[]) => area.name ?? (all.length > 1 ? 'Other' : '');

/** Drags a tile within its lane: to a free slot, or into the place of another tile. */
function dropIn({ lay }: FieldProps, far: Far, lane: LaneBox, members: Tile[], tile: Tile) {
  const rect = far.layout.tiles.get(tile.id)!;
  if (tile.item === undefined || alone(lane)) return;
  return (dy: number) => {
    const from = slotAt(lane.rect, rect.y);
    const to = Math.max(0, Math.min(lane.rows - 1, slotAt(lane.rect, rect.y + dy)));
    const there = members.find(
      (one) => one !== tile && slotAt(lane.rect, far.layout.tiles.get(one.id)!.y) === to,
    );
    if (to !== from && (!there || there.item !== undefined)) lay(tile, { from, to }, there);
  };
}

function Lane({ lane, members, ...props }: FieldProps & { lane: LaneBox; members: Tile[] }) {
  const { far } = props;
  const text = textSize(far);
  const dim = outside(far, areaKey(lane.area), lane.key);
  const solo = alone(lane);
  return (
    <>
      {!solo && !!members.length && (
        <button
          type="button"
          className="field-head field-lane"
          data-dim={dim || undefined}
          style={{ left: lane.rect.x, top: lane.rect.y, width: lane.rect.w }}
          onClick={() => props.look('topic', { area: lane.area, topic: lane.topic })}
        >
          {heading(lane.topic || 'Other', waiting(members))}
        </button>
      )}
      {members.map((tile) => {
        const rect = far.layout.tiles.get(tile.id)!;
        return (
          <TileView
            key={tile.id}
            tile={tile}
            rect={rect}
            solo={solo}
            lines={linesIn(rect.h, far.camera, text)}
            dim={dim}
            drop={dropIn(props, far, lane, members, tile)}
            open={() => props.open(tile.open)}
          />
        );
      })}
    </>
  );
}

function Area({ area, ...props }: FieldProps & { area: AreaBox }) {
  const { far, tiles } = props;
  const name = areaName(area, far.layout.areas);
  const inArea = tiles.filter((tile) => areaKey(tile.area) === area.key);
  const dim = outside(far, area.key);
  const { x: left, y: top, w: width, h: height } = area.rect;
  return (
    <>
      <div
        className="field-area"
        data-dim={dim || undefined}
        style={{ left, top, width, height }}
      />
      {name && (
        <button
          type="button"
          className="field-head field-name"
          data-dim={dim || undefined}
          style={{ left, top, maxWidth: width }}
          onClick={() => props.look('area', { area: area.name })}
        >
          {heading(name, waiting(inArea))}
        </button>
      )}
      {area.lanes.map((lane) => (
        <Lane
          key={lane.key}
          {...props}
          lane={lane}
          members={inArea.filter(
            (tile) => laneKey(tile) === lane.key && far.layout.tiles.has(tile.id),
          )}
        />
      ))}
    </>
  );
}

/**
 * The world seen from afar: the areas, their topics and one tile for each thing. It lies over the
 * card and moves with it, and while the card is looked at it is out of sight and out of reach.
 */
export function Field(props: FieldProps) {
  const { far } = props;
  const text = textSize(far);
  // One pixel of the screen, and the text of a tile, in the units of the world.
  const style: CSSProperties = {
    ...({
      '--one': `${1 / far.camera.k}px`,
      '--text': `${text / far.camera.k}px`,
    } as CSSProperties),
  };
  return (
    <Ride
      className="field"
      role="region"
      aria-label="Fields"
      data-field={far.look?.level}
      away={!far.look}
      camera={far.look ? far.camera : far.at}
      what={transform(far.at)}
      style={style}
    >
      {far.layout.areas.map((area) => (
        <Area key={area.key} {...props} area={area} />
      ))}
    </Ride>
  );
}
