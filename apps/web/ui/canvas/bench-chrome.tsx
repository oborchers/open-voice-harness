/** What every window of the workbench can do: move, resize, fill a part, go and be taken back. */
import { X } from 'lucide-react';
import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Button } from '../button';
import { cn } from '../cn';
import {
  covered,
  fillsAll,
  movedBy,
  resizedBy,
  surface,
  zoneAt,
  zoneRects,
  type Rect,
  type Zone,
} from './bench-geometry';
import { CardMenu, type MenuEntry } from './card-menu';
import { subjectOf } from './desk';
import type { Bench, BenchWindow } from './use-bench';
import { useDrag, type Drag } from './use-drag';

interface Acting {
  bench: Bench;
  window: BenchWindow;
}

/** The stage that a handle lies on, and how many units of the surface one pixel of it is. */
function stageOf(handle: HTMLElement) {
  const box = handle.closest('[data-surface]')!.getBoundingClientRect();
  return { box, across: surface.w / (box.width || 1), down: surface.h / (box.height || 1) };
}

/** Drags one handle of a window. The window follows at once; letting go sends one command. */
function useHandDrag(
  acting: Acting,
  change: (rect: Rect, dx: number, dy: number) => Rect,
  zones: boolean,
) {
  const { bench, window } = acting;
  const held = useRef<{ from: Rect; to: Rect; zone?: Zone | undefined }>(undefined);
  const stage = useRef<ReturnType<typeof stageOf>>(undefined);
  const drag: Drag = {
    start: () => (held.current = { from: window.rect, to: window.rect }),
    move: (dx, dy, at) => {
      const { box, across, down } = stage.current!;
      const now = held.current!;
      now.to = change(now.from, dx * across, dy * down);
      const point = { x: at.x - box.left, y: at.y - box.top };
      now.zone = zones ? zoneAt(point, { w: box.width, h: box.height }) : undefined;
      bench.setZone(now.zone);
      bench.hold(window.key, now.to);
    },
    cancel: () => {
      bench.setZone(undefined);
      bench.hold(window.key, undefined);
    },
    drop: () => {
      const { from, to, zone } = held.current!;
      bench.setZone(undefined);
      if (zone) return void bench.tile(window, zoneRects[zone]!, zone);
      const resized = to.w !== from.w || to.h !== from.h;
      void (resized ? bench.resize(window, to) : bench.move(window, to));
    },
  };
  const press = useDrag(drag);
  return (event: Parameters<typeof press>[0]) => {
    stage.current = stageOf(event.currentTarget);
    press(event);
  };
}

/** One step of an arrow key, in units of the surface. */
const step = 100;
const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-step, 0],
  ArrowRight: [step, 0],
  ArrowUp: [0, -step],
  ArrowDown: [0, step],
};

/** Arrows move the window whose head has the focus, with Shift they resize it. */
function byArrows({ bench, window }: Acting) {
  return (event: KeyboardEvent<HTMLElement>) => {
    const found = arrows[event.key];
    if (!found || event.target !== event.currentTarget) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const [dx, dy] = found;
    if (event.shiftKey) void bench.resize(window, resizedBy(window.rect, dx, dy));
    else void bench.move(window, movedBy(window.rect, dx, dy));
  };
}

const fill = ({ bench, window }: Acting, zone: Zone) =>
  void bench.tile(window, zoneRects[zone]!, zone);

const fillOrRestore = (acting: Acting) =>
  fillsAll(acting.window.rect) ? acting.bench.restore(acting.window) : fill(acting, 'all');

/** What is offered for a text that lies there as a window of its own. */
function textEntries({ bench: { desk }, window }: Acting): MenuEntry[] {
  const { ref, part } = window;
  const text = part ? undefined : desk.texts.get(ref);
  if (!text) return [];
  const { previous, about } = text.data;
  return [
    ...(desk.writing === ref ? [] : [{ label: 'Write here', run: () => desk.write(ref) }]),
    ...(previous === undefined
      ? []
      : [{ label: 'Undo text change', run: () => desk.undoText(ref) }]),
    ...(about && !desk.feedback
      ? [{ label: 'Show what it is about', run: () => desk.showAbout(ref) }]
      : []),
  ];
}

function feedbackEntry({ bench, window }: Acting): MenuEntry {
  const ref = subjectOf(window, bench.question);
  const { title, topic } = window;
  return { label: 'Give feedback', run: () => bench.desk.giveFeedback(ref, title, topic) };
}

/** While feedback takes the surface, what is out of sight can be put beside it. */
function feedbackEntries(bench: Bench): MenuEntry[][] {
  const { desk, windows } = bench;
  const others = windows.filter(
    (window) => window.hidden && !window.part && window.ref !== desk.feedback!.text,
  );
  return [
    others.map((window) => ({
      label: `Add ${window.title} to the feedback`,
      run: () => desk.addToFeedback(window),
    })),
    [{ label: 'Done with the feedback', run: desk.done }],
  ];
}

/** What is offered for the workbench as a whole. */
export function benchEntries(bench: Bench): MenuEntry[][] {
  if (bench.desk.feedback) return feedbackEntries(bench);
  return [
    [{ label: 'New text', run: bench.desk.newText }],
    bench.away.map((part) => ({
      label: `Bring back ${part.title}`,
      run: () => bench.bringBack(part),
    })),
    [
      { label: 'Tidy up', run: bench.tidy },
      { label: 'Undo', run: () => bench.undo() },
    ],
  ];
}

function entries(acting: Acting): MenuEntry[][] {
  const { bench, window } = acting;
  if (bench.desk.feedback) return [textEntries(acting), ...feedbackEntries(bench)];
  return [
    [...textEntries(acting), feedbackEntry(acting)],
    [
      { label: 'Left half', run: () => fill(acting, 'left') },
      { label: 'Right half', run: () => fill(acting, 'right') },
      {
        label: fillsAll(window.rect) ? 'Restore size' : 'Full surface',
        run: () => fillOrRestore(acting),
      },
      { label: 'Bring to front', run: () => bench.raise(window) },
      { label: 'Take off the workbench', run: () => bench.close(window) },
    ],
    ...benchEntries(bench),
  ];
}

const control = (event: MouseEvent) => !!(event.target as Element).closest('button, a, input');

/**
 * The head of a window: it is what the window is taken up by, its menu opens there and its key
 * takes it off.
 */
export function WindowHead({
  bench,
  window,
  name,
  className,
  children,
}: Acting & { name: string; className: string; children: ReactNode }) {
  const press = useHandDrag({ bench, window }, movedBy, true);
  // Beside feedback a window stands where the divider puts it.
  const fixed = !!bench.desk.feedback;
  const onKeyDown = byArrows({ bench, window });
  return (
    <CardMenu groups={entries({ bench, window })} bare>
      <div
        className={cn(className, 'select-none')}
        data-handle=""
        // A Tab stop, so that the keyboard moves the window and reaches its menu.
        tabIndex={0}
        onPointerDown={fixed ? undefined : press}
        onKeyDown={fixed ? undefined : onKeyDown}
        onDoubleClick={(event) => fixed || control(event) || fillOrRestore({ bench, window })}
      >
        {children}
        {!fixed && (
          <Button
            variant="ghost"
            size="icon"
            className="size-9 shrink-0 text-muted"
            aria-label={`Take ${name} off the workbench`}
            onClick={() => bench.close(window)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        )}
      </div>
    </CardMenu>
  );
}

/** The foot of a window: who brought it here, and the way back, and the corner that resizes. */
export function WindowFoot({ bench, window }: Acting) {
  const grip = useHandDrag({ bench, window }, resizedBy, false);
  const { by } = window;
  return (
    <>
      {by && (
        <p className="bench-by">
          by {by}
          <button type="button" onClick={() => bench.undo(by)}>
            Undo
          </button>
        </p>
      )}
      <div className="bench-grip" data-grip="" aria-hidden="true" onPointerDown={grip} />
    </>
  );
}

/** A press on a window that lies partly behind another brings it to the front. */
export function raiseOnPress({ bench, window }: Acting) {
  return () => {
    const others = bench.windows.filter(({ key }) => key !== window.key);
    if (covered(window, others)) bench.raise(window);
  };
}
