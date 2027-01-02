import { X } from 'lucide-react';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Button } from '../button';
import { cn } from '../cn';
import {
  freePlace,
  least,
  pin,
  place,
  putAway,
  raise,
  untouched,
  type Layout,
  type Rect,
} from './bench-layout';
import { useDrag } from './use-drag';

/** The workbench of the shown question. Off on a phone, on a sheet and while it is a card. */
export interface Bench {
  on: boolean;
  /** Whether parts may be put away. Not on an approval, which shows all that it covers. */
  removable: boolean;
  layout: Layout;
  change: (next: (layout: Layout) => Layout) => void;
  /** What the shown version of the question rests on, by ID. */
  rests: readonly string[];
  /** What lies on the workbench beside the parts of the card. */
  extras?: ReactNode;
}

export const card: Bench = {
  on: false,
  removable: false,
  rests: [],
  layout: untouched,
  change: () => {},
};
export const BenchContext = createContext<Bench>(card);
export const useBench = () => useContext(BenchContext);

interface PieceFacts {
  id: string;
  name: string;
  /** It stays on the workbench and grows with what it holds. */
  fixed: boolean;
}
/** Outside of a part, as on a sheet, there is nothing to take up. */
const PieceContext = createContext<PieceFacts>({ id: '', name: '', fixed: true });

/** A box in the pixels of the card, also while the card is drawn smaller. */
function boxOf(element: Element, card: HTMLElement): Rect {
  const origin = card.getBoundingClientRect();
  const scale = origin.width / card.offsetWidth || 1;
  const box = element.getBoundingClientRect();
  return {
    x: (box.left - origin.left) / scale - card.clientLeft,
    y: (box.top - origin.top) / scale - card.clientTop,
    w: box.width / scale,
    h: box.height / scale,
  };
}

/** Where every part stands now, and how high the card is. */
export function measure(card: HTMLElement) {
  const parts = [...card.querySelectorAll<HTMLElement>('[data-part]')];
  const rects = Object.fromEntries(
    parts
      .filter((part) => part.offsetWidth)
      .map((part) => [part.dataset['part']!, boxOf(part, card)]),
  );
  return { rects, height: card.clientHeight };
}

const clamp = (value: number, from: number, to: number) => Math.max(from, Math.min(value, to));

/** What one part needs to be moved or resized: its card, its place now and the room around. */
function taken(handle: HTMLElement, layout: Layout, id: string) {
  const root = handle.closest<HTMLElement>('[data-bench]')!;
  const measured = measure(root);
  const from = layout.pinned?.rects[id] ?? measured.rects[id]!;
  const area = boxOf(root.closest('[data-bench-area]') ?? root, root);
  return { measured, from, area };
}

type Change = (from: Rect, dx: number, dy: number, area: Rect) => Rect;

/** Dragging one handle of a part. Escape puts the part back. */
function usePartDrag(change: Change) {
  const bench = useBench();
  const { id } = useContext(PieceContext);
  const held = useRef<ReturnType<typeof taken>>(undefined);
  const handle = useRef<HTMLElement>(undefined);
  const press = useDrag({
    start: () => {
      held.current = taken(handle.current!, bench.layout, id);
      const { measured } = held.current;
      bench.change((layout) => raise(pin(layout, measured.rects, measured.height), id));
    },
    move: (dx, dy) => {
      const { from, area } = held.current!;
      bench.change((layout) => place(layout, id, change(from, dx, dy, area)));
    },
    cancel: () => {
      const { from } = held.current!;
      bench.change((layout) => place(layout, id, from));
    },
  });
  return {
    onPointerDown: (event: Parameters<typeof press>[0]) => {
      handle.current = event.currentTarget;
      press(event);
    },
  };
}

/**
 * A part stays within reach: not above the stage and not past its sides. One that is wider than
 * the stage moves between its two edges.
 */
const moved: Change = (from, dx, dy, area) => {
  const edge = area.x + area.w - from.w;
  return {
    ...from,
    x: clamp(from.x + dx, Math.min(area.x, edge), Math.max(area.x, edge)),
    y: Math.max(from.y + dy, area.y),
  };
};

const resized: Change = (from, dx, dy) => ({
  ...from,
  w: Math.max(least.w, from.w + dx),
  h: Math.max(least.h, from.h + dy),
});

/** Takes the part off the workbench. The others stay where they are. */
function PutAway() {
  const bench = useBench();
  const { id, name, fixed } = useContext(PieceContext);
  // A sheet that was laid beside an approval is none of what it covers.
  if (fixed || !(bench.removable || bench.layout.added.includes(id))) return null;
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-9 shrink-0 text-muted"
      aria-label={`Put away ${name}`}
      onClick={(event) => {
        const root = event.currentTarget.closest<HTMLElement>('[data-bench]')!;
        const { rects, height } = measure(root);
        bench.change((layout) => putAway(pin(layout, rects, height), { id, name }));
      }}
    >
      <X className="size-4" aria-hidden="true" />
    </Button>
  );
}

/**
 * What the head of a part needs on the workbench: the handlers that make it drag and the key that
 * puts the part away. On the card both are empty.
 */
export function useHandle() {
  const { on } = useBench();
  const drag = usePartDrag(moved);
  return on
    ? { handle: { ...drag, 'data-handle': '' }, close: <PutAway /> }
    : { handle: {}, close: null };
}

/** The head of a part that has none of its own. */
function PieceHead() {
  const { name } = useContext(PieceContext);
  const { handle, close } = useHandle();
  return (
    <div {...handle} className="flex min-h-9 items-center gap-2 pr-1 pl-4">
      <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-muted">{name}</h3>
      {close}
    </div>
  );
}

function Grip() {
  const drag = usePartDrag(resized);
  return <div {...drag} className="bench-grip" data-grip="" aria-hidden="true" />;
}

const styleOf = (layout: Layout, id: string, fixed: boolean): CSSProperties | undefined => {
  const rect = layout.pinned?.rects[id];
  if (!rect) return undefined;
  const { x: left, y: top, w: width, h } = rect;
  const height = fixed ? { minHeight: h } : { height: h };
  return { left, top, width, ...height, zIndex: layout.front.indexOf(id) + 2 };
};

interface PieceProps {
  /** Stays the same for as long as the question is shown. */
  id: string;
  name: string;
  /** The part brings its own head, which takes `useHandle`. */
  headed?: boolean;
  /** Its content has no room of its own around it. Else a part without a head gets it. */
  padded?: boolean;
  fixed?: boolean;
  /** How it stands on the card. */
  className?: string | undefined;
  children: ReactNode;
}

/** A part that arrived after the others were pinned takes a free place of its own. */
function useNewcomer(id: string) {
  const { on, layout, change } = useBench();
  const homeless = on && !!layout.pinned && !layout.pinned.rects[id];
  useLayoutEffect(() => {
    if (!homeless) return;
    change((now) => {
      const rects = now.pinned!.rects;
      return place(now, id, rects[id] ?? freePlace(rects, rects['question']));
    });
  }, [homeless, id]);
}

/**
 * One part of a question. The card and the workbench draw the same elements, so that a page in a
 * frame loads once and what was typed stays; only the classes and the place change.
 */
export function Piece(props: PieceProps) {
  const { id, name, headed, padded = !headed, fixed = false, className, children } = props;
  const { on, layout, removable } = useBench();
  const away = on && removable && layout.away.some((part) => part.id === id);
  const facts = useMemo(() => ({ id, name, fixed }), [id, name, fixed]);
  useNewcomer(id);
  const style = on ? styleOf(layout, id, fixed) : undefined;
  return (
    <PieceContext.Provider value={facts}>
      <div
        data-part={id}
        data-pinned={style ? '' : undefined}
        hidden={away}
        className={cn(on ? 'bench-piece' : (className ?? 'min-w-0'))}
        style={style}
      >
        {on && !headed && <PieceHead />}
        <div className={on ? cn('bench-body', padded && 'bench-padded') : 'contents'}>
          {children}
        </div>
        {on && <Grip />}
      </div>
    </PieceContext.Provider>
  );
}
