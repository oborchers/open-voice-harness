import { useRef, useState } from 'react';
import { cn } from '../cn';
import type { Ports } from '../hooks';
import type { Rect } from './fields';
import { questionParts } from './model';
import { Still, TextStill } from './preview';
import type { Tile } from './tiles';
import { useDrag } from './use-drag';

export interface WindowViewProps {
  ports: Ports;
  tile: Tile;
  rect: Rect;
  /** It stands alone in its topic, which its head then names. */
  solo: boolean;
  /** More than one sender brought what lies here, so each window names its own. */
  signed: boolean;
  /** How much larger than close by it draws what it holds. */
  zoom: number;
  /** Out of sight, beside the part that fills the stage. */
  gone: boolean;
  /** Called when the window was dragged and let go this far away. Absent where it has no other. */
  drop: ((dx: number, dy: number) => void) | undefined;
  open: () => void;
}

const label = ({ number, title, topic, waiting }: Tile, solo: boolean) =>
  [number && `No. ${number}`, solo && topic, title, waiting > 0 && 'waits for you']
    .filter(Boolean)
    .join(', ');

/** Lays the content out smaller and draws it larger, which every engine does alike. */
const zoomed = (zoom: number) => ({
  width: `${100 / zoom}%`,
  height: `${100 / zoom}%`,
  transform: `scale(${zoom})`,
});

/** A drag moves the window with the pointer; letting go says how far it went. */
function useWindowDrag(drop: WindowViewProps['drop']) {
  const [moved, setMoved] = useState<{ x: number; y: number }>();
  const last = useRef({ x: 0, y: 0 });
  const dragged = useRef(false);
  const press = useDrag({
    start: () => {
      dragged.current = true;
      setMoved({ x: 0, y: 0 });
    },
    move: (x, y) => {
      last.current = { x, y };
      setMoved(last.current);
    },
    cancel: () => setMoved(undefined),
    drop: () => {
      setMoved(undefined);
      drop?.(last.current.x, last.current.y);
    },
  });
  return {
    moved,
    onPointerDown: (event: Parameters<typeof press>[0]) => {
      dragged.current = false;
      if (drop) press(event);
    },
    /** The click that ends a drag opens nothing. A key, which has no pointer, always does. */
    clicked: ({ detail }: { detail: number }) => detail === 0 || !dragged.current,
  };
}

/**
 * The line of the head: the number, what the window is of and until when. A question names its
 * topic, everything else itself.
 */
function Head({ tile, solo, signed }: Pick<WindowViewProps, 'tile' | 'solo' | 'signed'>) {
  const { number, kind, title, topic, note, sender, more, late } = tile;
  const question = kind === 'question';
  const aside = note ?? (question ? signed && sender : solo && topic);
  return (
    <div className="win-head">
      {number && <span className="win-number">{number}</span>}
      <span className="win-name">{question ? topic || sender : title}</span>
      {solo && !!more && <span className="win-more">+{more} more</span>}
      <span className={cn('win-note', question && note && 'win-due', late && 'win-late')}>
        {aside}
      </span>
    </div>
  );
}

/** The question itself, what is recommended and what can be chosen. */
function Words({ tile }: { tile: Tile }) {
  const { title, recommendation, options } = tile;
  const { lead, rest } = questionParts(title);
  return (
    <>
      <p className="win-question">{lead}</p>
      {rest && <p className="win-rest">{rest}</p>}
      {recommendation && <p className="win-advice">{recommendation}</p>}
      {!!options?.length && (
        <p className="win-options">
          {options.map(({ label: name, recommended }) => (
            <span key={name} data-recommended={recommended || undefined}>
              {name}
            </span>
          ))}
        </p>
      )}
    </>
  );
}

/** What the window shows below its words. */
function Basis({ ports, tile }: Pick<WindowViewProps, 'ports' | 'tile'>) {
  const { refs, facts, text } = tile.basis;
  if (tile.kind === 'sheet' && text)
    return (
      <div className="win-shown">
        <TextStill text={text} />
      </div>
    );
  return (
    <>
      {facts && (
        <dl className="win-facts">
          {facts.map(({ label: name, value }) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!refs.length && (
        <div className="win-shown">
          {refs.slice(0, 2).map((id) => (
            <Still key={id} ports={ports} id={id} />
          ))}
        </div>
      )}
      {!refs.length && text && (
        <div className="win-shown">
          <TextStill text={text} />
        </div>
      )}
    </>
  );
}

/**
 * One thing seen from afar, as a window that shows what it holds. Nothing in it can be used; a
 * press anywhere opens its card.
 */
export function WindowView(props: WindowViewProps) {
  const { ports, tile, rect, solo, signed, zoom, gone, drop, open } = props;
  const { moved, onPointerDown, clicked } = useWindowDrag(drop);
  const { x, y, w: width, h: height } = rect;
  return (
    <div
      className={cn('win', moved && 'win-held')}
      data-window={tile.kind}
      data-waiting={tile.waiting > 0 || undefined}
      data-gone={gone || undefined}
      inert={gone}
      style={{ left: x + (moved?.x ?? 0), top: y + (moved?.y ?? 0), width, height }}
    >
      <div className="win-content" style={zoomed(zoom)} inert aria-hidden="true">
        <Head tile={tile} solo={solo} signed={signed} />
        <div className="win-body">
          {tile.kind === 'question' && <Words tile={tile} />}
          <Basis ports={ports} tile={tile} />
        </div>
      </div>
      <button
        type="button"
        className="win-press"
        data-tile={tile.id}
        aria-label={label(tile, solo)}
        onPointerDown={onPointerDown}
        onClick={(event) => clicked(event) && open()}
      />
    </div>
  );
}
