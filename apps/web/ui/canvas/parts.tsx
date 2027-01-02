import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { cn } from '../cn';
import { placeStyle } from './bench-geometry';
import { raiseOnPress, WindowFoot, WindowHead } from './bench-chrome';
import type { Bench, BenchWindow } from './use-bench';

/** The question as it lies on the workbench. Absent on a phone, on a sheet and on the card. */
export interface Lay {
  bench: Bench;
  /** The window of one part of the question, `question` for the question itself. */
  window: (part: string) => BenchWindow | undefined;
  /** Shows the question as its card, which holds everything in sight. */
  card: () => void;
  /** Of the question's own window: what its menu holds to send it, and where it went. */
  sending?: { more: ReactNode; sent: string | undefined } | undefined;
}

export const LayContext = createContext<Lay | undefined>(undefined);
export const useLay = () => useContext(LayContext);

interface PieceFacts {
  name: string;
  window: BenchWindow | undefined;
}
const PieceContext = createContext<PieceFacts>({ name: '', window: undefined });

/** The head of a part: on the card a line of its own, on the workbench also its handle. */
export function Handle({ className, children }: { className: string; children: ReactNode }) {
  const lay = useLay();
  const { name, window } = useContext(PieceContext);
  if (!lay || !window) return <div className={className}>{children}</div>;
  const own = window.part ? undefined : lay.sending;
  return (
    <WindowHead
      bench={lay.bench}
      window={window}
      name={name}
      more={own?.more}
      className={className}
    >
      {children}
      {own?.sent && <span className="truncate text-sm text-muted">{own.sent}</span>}
    </WindowHead>
  );
}

/** The head of a part that has none of its own. */
function PieceHead() {
  const { name, window } = useContext(PieceContext);
  const own = window && !window.part ? window : undefined;
  return (
    <Handle className="bench-head">
      {own && <span className="win-number">{own.item}</span>}
      <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{own?.topic || name}</h3>
    </Handle>
  );
}

interface PieceProps {
  /** Stays the same for as long as the question is shown. */
  id: string;
  name: string;
  /** The part brings its own head, which takes `Handle`. */
  headed?: boolean;
  /** Its content has no room of its own around it. Else a part without a head gets it. */
  padded?: boolean;
  /** How it stands on the card. */
  className?: string | undefined;
  children: ReactNode;
}

/** How a part is drawn on the workbench, at the size that its content is set to. */
function onSurface(lay: Lay, window: BenchWindow) {
  return {
    style: { ...placeStyle(window.rect), zIndex: window.z + 1 },
    zoom: window.zoom === 100 ? undefined : { zoom: window.zoom / 100 },
    onPointerDownCapture: raiseOnPress({ bench: lay.bench, window }),
    foot: <WindowFoot bench={lay.bench} window={window} />,
  };
}

/** The box of a part and the one around its content, on the card or on the workbench. */
const drawnAs = (laid: boolean, padded: boolean, onCard: string | undefined) =>
  laid
    ? { piece: 'bench-piece', body: cn('bench-body', padded && 'bench-padded') }
    : { piece: onCard ?? 'min-w-0', body: 'contents' };

/**
 * One part of a question. The card and the workbench draw the same elements, so that a page in a
 * frame loads once and what was typed stays; only the classes and the place change.
 */
export function Piece(props: PieceProps) {
  const { id, name, headed, padded = !headed, className, children } = props;
  const lay = useLay();
  const window = lay?.window(id);
  const facts = useMemo(() => ({ name, window }), [name, window]);
  const placed = lay && window ? onSurface(lay, window) : undefined;
  const classes = drawnAs(!!lay, padded, className);
  return (
    <PieceContext.Provider value={facts}>
      <div
        data-part={id}
        data-pinned={lay ? '' : undefined}
        // What the workbench does not hold is out of sight there and stays on the card.
        hidden={!!lay && !window}
        className={classes.piece}
        style={placed?.style}
        onPointerDownCapture={placed?.onPointerDownCapture}
      >
        {lay && !headed && <PieceHead />}
        <div className={classes.body} style={placed?.zoom}>
          {children}
        </div>
        {placed?.foot}
      </div>
    </PieceContext.Provider>
  );
}
