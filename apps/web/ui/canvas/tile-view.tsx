import { useRef, useState, type CSSProperties } from 'react';
import { cn } from '../cn';
import type { Rect } from './fields';
import type { Tile } from './tiles';
import { useDrag } from './use-drag';

export interface TileViewProps {
  tile: Tile;
  rect: Rect;
  /** It stands alone in its topic, which it then names itself. */
  solo: boolean;
  /** Lines of text that fit into it as it is drawn now. */
  lines: number;
  dim: boolean;
  /** Called when the tile was dragged and let go `dy` away. Absent where there is nowhere to go. */
  drop: ((dy: number) => void) | undefined;
  open: () => void;
}

const label = ({ number, title, topic, waiting }: Tile, solo: boolean) =>
  [number && `No. ${number}`, solo && topic, title, waiting > 0 && 'waits for you']
    .filter(Boolean)
    .join(', ');

/** A drag moves the tile with the pointer; letting go says how far it went. */
function useTileDrag(drop: TileViewProps['drop']) {
  const [dy, setDy] = useState<number>();
  const moved = useRef(0);
  const dragged = useRef(false);
  const press = useDrag({
    start: () => {
      dragged.current = true;
      setDy(0);
    },
    move: (_, down) => {
      moved.current = down;
      setDy(down);
    },
    cancel: () => setDy(undefined),
    drop: () => {
      setDy(undefined);
      drop?.(moved.current);
    },
  });
  return {
    dy,
    onPointerDown: (event: Parameters<typeof press>[0]) => {
      dragged.current = false;
      if (drop) press(event);
    },
    /** The click that ends a drag opens nothing. A key, which has no pointer, always does. */
    clicked: ({ detail }: { detail: number }) => detail === 0 || !dragged.current,
  };
}

/** One thing seen from afar. A press opens its card. */
export function TileView({ tile, rect, solo, lines, dim, drop, open }: TileViewProps) {
  const { dy, onPointerDown, clicked } = useTileDrag(drop);
  const { x: left, y: top, w: width, h: height } = rect;
  const noted = !!tile.note && (lines > 2 || !!tile.late);
  const title = Math.max(1, lines - Number(solo) - Number(noted));
  const style: CSSProperties = {
    left,
    top: top + (dy ?? 0),
    width,
    height,
    ...({ '--lines': title } as CSSProperties),
  };
  return (
    <button
      type="button"
      className={cn('field-tile', dy !== undefined && 'z-10 shadow-lg')}
      data-tile={tile.id}
      data-waiting={tile.waiting > 0 || undefined}
      data-dim={dim || undefined}
      style={style}
      aria-label={label(tile, solo)}
      onPointerDown={onPointerDown}
      onClick={(event) => clicked(event) && open()}
    >
      {solo && <span className="field-topic">{tile.topic}</span>}
      <span className={cn('field-title', solo && 'field-under')}>
        {tile.number && <span className="field-number">{tile.number}</span>}
        {tile.title}
      </span>
      {noted && <span className={cn('field-note', tile.late && 'text-bad')}>{tile.note}</span>}
    </button>
  );
}
