import { PanelLeft } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { fitVisualViewport } from '../../platform/visual-viewport';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { useLayer } from '../layers';
import { CanvasBar, type BarProps } from './bar';
import { DistanceSwitch, WorkThrough } from './distance';
import { FileDrop } from './file-drop';
import { useHanding } from './use-handing';
import { Field } from './field';
import { OverviewLines } from './overview';
import { Progress } from './progress';
import { scopeName, type Scope } from './scope';
import type { DropPlace } from '../../platform/api-canvas';
import type { Point } from './bench-geometry';
import { Stage } from './stage';
import { withTexts } from './scope';
import { tileId, tilesOf, type Tile } from './tiles';
import { partOf, travel, useUndoKey, type ToBench, type Travel } from './travel';
import { useBench, type Bench } from './use-bench';
import { Carried, onSurface, useCarry } from './use-carry';
import type { Answers } from './use-decisions';
import { useFar, type Spot } from './use-far';
import { usePinch } from './use-pinch';
import { usePreloaded } from './use-preloaded';
import { usePlaces } from './use-places';
import { useStack, type Stack } from './use-stack';
import { useFollowCall, type Presented } from './use-presented';

export interface CanvasViewProps {
  ports: Ports;
  answers: Answers;
  /** The phone layout: the card alone, without the overview beside it. */
  narrow: boolean;
  signedIn: boolean;
  inCall: boolean;
  /** Back to the conversations. */
  leave: () => void;
  /** What must be seen from here too: the connection, warnings and waiting approvals. */
  status: ReactNode;
  /** The call bar and the input row below the card. */
  bar: BarProps;
}

/** The canvas follows the visible area, so an open phone keyboard never covers its keys. */
function useFittedCanvas() {
  const canvas = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (canvas.current ? fitVisualViewport(canvas.current) : undefined), []);
  return canvas;
}

function Counter({ stack, above }: { stack: Stack; above: boolean }) {
  const { order, scope, given, listed, list, undo, query } = stack;
  if (!query.data) return null;
  return (
    <Progress
      left={order.length}
      within={scope ? scopeName(scope) : undefined}
      given={given}
      listed={listed}
      toggle={() => list(!listed)}
      undo={undo}
      above={above}
    />
  );
}

/** The world seen from afar: what lies where, and the camera of it. A phone has none. */
function useWorld({ ports, narrow, signedIn }: CanvasViewProps, stack: Stack) {
  const places = usePlaces(ports, signedIn && !narrow);
  const { value, sheets, placeOf, now } = stack;
  // Without the places of the canvas nothing is put anywhere, so that nothing jumps later.
  const tiles = places.canvas
    ? tilesOf({ lists: value, sheets, canvas: places.canvas, placeOf, now })
    : [];
  usePreloaded(ports, narrow ? [] : tiles);
  const shown = stack.artifact || stack.file ? undefined : (stack.sheet ?? stack.decision);
  const current = stack.file ?? stack.artifact ?? (shown && tileId(shown));
  const far = useFar(tiles, current);
  if (narrow && far.look) far.ride(undefined);
  const there = tiles.find((tile) => tile.id === current);
  return { places, tiles, far, shown, there: there && spotOf(there) };
}

const spotOf = ({ area, topic }: Tile): Spot => ({ area, topic });

/** A file takes the topic that the user looks at. "Other" and everything name none. */
const placeOfDrop = (part: Scope | undefined): DropPlace => ({
  ...(part?.area && { area: part.area }),
  ...(part?.topic && { topic: part.topic }),
});

/**
 * Where dropped and pasted files go: the overview, the workbench and a canvas on which nothing
 * lies yet, which has no overview. A phone takes none.
 */
function useDropping(
  { narrow }: CanvasViewProps,
  {
    stack,
    far,
    bench,
    at,
  }: { stack: Stack; far: ReturnType<typeof useFar>; bench: Bench; at: string },
) {
  const onBench = at === 'bench';
  /** The topic of the question on the workbench, else the part that the sidebar has chosen. */
  const ofBench = () => {
    const question = cardOf(stack, bench.question);
    return (question && stack.placeOf(question)) ?? stack.scope;
  };
  return {
    enabled: !narrow && (onBench || !!far.look || !far.areas),
    place: () => placeOfDrop(onBench ? ofBench() : far.look && partOf(far.look, far.areas)),
    added(refs: string[], point: Point | undefined) {
      far.arrived(refs);
      if (onBench) {
        const box = point && far.element?.getBoundingClientRect();
        for (const ref of refs) void bench.lay(ref, box ? onSurface(box, point) : undefined);
      } else if (!far.look) far.ride({ level: 'all' }); // What was dropped shows at once.
    },
  };
}

/** The topic of the window that an element belongs to, if it belongs to one. */
function spotUnder(tiles: Tile[], over: Element): Spot | undefined {
  const id = over.closest<HTMLElement>('[data-tile]')?.dataset['tile'];
  const found = tiles.find((tile) => tile.id === id);
  return found && spotOf(found);
}

/** The workbench as the ways to it see it. A phone has none. */
function toBench({ narrow, answers }: CanvasViewProps, bench: Bench): ToBench | undefined {
  if (narrow) return;
  const { shown, show } = answers.bench;
  const question = bench.question;
  const empty = !bench.windows.length;
  return { shown, show, lay: (ref) => void bench.lay(ref), question, empty };
}

/** What was just done on the workbench, with the way back beside it. */
function Done({ bench, at }: { bench: Bench; at: string }) {
  if (at !== 'bench' || !bench.done) return null;
  return (
    <p role="status" className="ml-auto flex min-w-0 items-center gap-3 text-sm">
      <span className="truncate">{bench.done}</span>
      <Button
        variant="ghost"
        size="sm"
        className="font-semibold underline"
        onClick={() => bench.undo()}
      >
        Undo
      </Button>
    </p>
  );
}

/** The stack opens cards by their ID, and an edition of a series lies there under its name. */
const cardOf = (stack: Stack, ref: string | undefined) =>
  stack.all.find((one) => tileId(one) === ref)?.id;

/** The windows of the overview that lie on the workbench too, and how a window gets there. */
function useBenchOf(props: CanvasViewProps, stack: Stack, root: RefObject<HTMLElement | null>) {
  const bench = useBench(props.ports, props.signedIn && !props.narrow);
  const lying = new Set(bench.windows.filter(({ part }) => !part).map(({ ref }) => ref));
  const to = toBench(props, bench);
  return { bench, lying, to: to && { ...to, question: cardOf(stack, bench.question) }, root };
}

/** Carrying a window of the overview there. */
function useCarried(
  { ports }: CanvasViewProps,
  { bench, to, root }: ReturnType<typeof useBenchOf>,
  stage: HTMLElement | null,
  travelling: Travel,
) {
  return useCarry({
    env: ports.env,
    bench,
    shown: travelling.at === 'bench',
    root: () => (to ? root.current : null),
    stage: () => stage,
    open: () => travelling.to('bench'),
    leave: travelling.overview,
  });
}

function Header(
  props: CanvasViewProps & {
    stack: Stack;
    travelling: Travel;
    counter: ReactNode;
    work: ReactNode;
    bench: Bench;
  },
) {
  const { narrow, leave, travelling, counter, work, bench } = props;
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 px-2">
      <Button variant="ghost" size="sm" className="h-11 px-2" onClick={leave}>
        <PanelLeft className="size-5" aria-hidden="true" />
        <span className={narrow ? 'sr-only' : undefined}>Conversations</span>
      </Button>
      <h1 className="sr-only">Canvas</h1>
      {narrow && counter}
      {work}
      <Done bench={bench} at={travelling.at} />
      {!narrow && <DistanceSwitch travel={travelling} lying={bench.windows.length} />}
    </header>
  );
}

/** What waits for the user, one card at a time, or all of it from afar. */
export function CanvasView(props: CanvasViewProps) {
  const { ports, answers, narrow, signedIn, inCall, status, bar } = props;
  const stack = useStack(ports, answers, signedIn);
  const { places, tiles, far, shown, there } = useWorld(props, stack);
  const canvas = useFittedCanvas();
  const surface = useBenchOf(props, stack, canvas);
  const { bench, lying } = surface;
  const travelling = travel({ stack, far, bench: surface.to, shown, there });
  const handing = useHanding(ports, places);
  const dropping = useDropping(props, { stack, far, bench, at: travelling.at });
  const carried = useCarried(props, surface, far.element, travelling);
  const { follow } = stack;
  const { ride } = far;
  const { show } = answers.bench;
  const following = useCallback(
    ({ ref, only }: Presented) => {
      follow(ref, only);
      show(false);
      ride(undefined);
    },
    [follow, show, ride],
  );
  useFollowCall(inCall ? following : undefined, true);
  useLayer(() => stack.list(false), stack.listed);
  const undo = travelling.at === 'bench' ? () => bench.undo() : undefined;
  useUndoKey(canvas, far.look ? places.undo : undo);
  usePinch(far.element, (closer, over) => travelling.step(closer, spotUnder(tiles, over)));
  const counter = <Counter stack={stack} above={!narrow} />;
  const work = <WorkThrough {...{ far, stack }} travel={travelling} />;
  return (
    <div
      ref={canvas}
      className="fixed inset-x-0 top-[var(--visible-top,0px)] flex h-[var(--visible-height,100dvh)] flex-col bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink"
    >
      <Header {...props} {...{ stack, travelling, counter, work, bench }} />
      {status}
      <div className="flex min-h-0 flex-1">
        {!narrow && (
          <div className="w-60 shrink-0 overflow-y-auto overscroll-contain border-r border-line">
            <OverviewLines
              value={withTexts(
                stack.overview,
                tiles.filter((tile) => tile.kind === 'text' || tile.kind === 'file'),
              )}
              total={stack.total}
              scope={stack.scope}
              choose={travelling.choose}
            />
          </div>
        )}
        <FileDrop ports={ports} {...dropping}>
          <Stage
            {...{ ports, answers, stack, narrow, inCall, counter, far, bench, handing }}
            field={
              narrow ? null : (
                <Field
                  {...{ ports, far, tiles, handing }}
                  look={(area) => travelling.choose(area === undefined ? {} : { area })}
                  open={travelling.card}
                  swap={places.swap}
                  carry={carried.carry}
                  lay={(ref, title) => void bench.lay(ref, undefined, title)}
                  lying={lying}
                />
              )
            }
          />
        </FileDrop>
      </div>
      <CanvasBar {...bar} />
      <Carried held={carried.held} box={carried.box} />
    </div>
  );
}
