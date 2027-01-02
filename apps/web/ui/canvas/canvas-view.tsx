import { PanelLeft } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';
import { fitVisualViewport } from '../../platform/visual-viewport';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { useLayer } from '../layers';
import { CanvasBar, type BarProps } from './bar';
import { DistanceSwitch, WorkThrough } from './distance';
import { Field } from './field';
import { laneOf } from './fields';
import { OverviewLines } from './overview';
import { Progress } from './progress';
import { scopeName } from './scope';
import { Stage } from './stage';
import { tileId, tilesOf } from './tiles';
import { travel, useUndoKey, type Travel } from './travel';
import type { Answers } from './use-decisions';
import { useFar, type Far, type Spot } from './use-far';
import { usePinch } from './use-pinch';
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
  const shown = stack.sheet ?? stack.decision;
  const far = useFar(tiles, shown && tileId(shown));
  if (narrow && far.look) far.ride(undefined);
  return { places, tiles, far, shown };
}

/** The topic of the tile that an element belongs to, if it belongs to one. */
function spotUnder(far: Far, over: Element): Spot | undefined {
  const id = over.closest<HTMLElement>('[data-tile]')?.dataset['tile'];
  const rect = id ? far.layout.tiles.get(id) : undefined;
  const lane = rect && laneOf(far.layout, rect);
  return lane && { area: lane.area, topic: lane.topic };
}

function Header(
  props: CanvasViewProps & {
    stack: Stack;
    travelling: Travel;
    counter: ReactNode;
    work: ReactNode;
  },
) {
  const { narrow, leave, travelling, counter, work } = props;
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 px-2">
      <Button variant="ghost" size="sm" className="h-11 px-2" onClick={leave}>
        <PanelLeft className="size-5" aria-hidden="true" />
        <span className={narrow ? 'sr-only' : undefined}>Conversations</span>
      </Button>
      <h1 className="sr-only">Canvas</h1>
      {narrow && counter}
      {work}
      {!narrow && <DistanceSwitch travel={travelling} />}
    </header>
  );
}

/** What waits for the user, one card at a time, or all of it from afar. */
export function CanvasView(props: CanvasViewProps) {
  const { ports, answers, narrow, signedIn, inCall, status, bar } = props;
  const stack = useStack(ports, answers, signedIn);
  const { places, tiles, far, shown } = useWorld(props, stack);
  const travelling = travel({ stack, far, bench: answers.bench, shown });
  const { follow } = stack;
  const { ride } = far;
  const following = useCallback(
    ({ ref, only }: Presented) => {
      follow(ref, only);
      ride(undefined);
    },
    [follow, ride],
  );
  useFollowCall(inCall ? following : undefined, true);
  const canvas = useFittedCanvas();
  useLayer(() => stack.list(false), stack.listed);
  useUndoKey(canvas, far.look ? places.undo : undefined);
  usePinch(far.element, (closer, over) => travelling.step(closer, spotUnder(far, over)));
  const counter = <Counter stack={stack} above={!narrow} />;
  const work = <WorkThrough {...{ far, stack, tiles }} travel={travelling} />;
  return (
    <div
      ref={canvas}
      className="fixed inset-x-0 top-[var(--visible-top,0px)] flex h-[var(--visible-height,100dvh)] flex-col bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink"
    >
      <Header {...props} {...{ stack, travelling, counter, work }} />
      {status}
      <div className="flex min-h-0 flex-1">
        {!narrow && (
          <div className="w-60 shrink-0 overflow-y-auto overscroll-contain border-r border-line">
            <OverviewLines
              value={stack.overview}
              total={stack.total}
              scope={stack.scope}
              choose={travelling.choose}
            />
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Stage
            {...{ ports, answers, stack, narrow, inCall, counter, far }}
            field={
              narrow ? null : (
                <Field
                  {...{ far, tiles }}
                  look={(level, spot) => travelling.to(level, spot)}
                  open={travelling.card}
                  lay={places.lay}
                />
              )
            }
          />
        </div>
      </div>
      <CanvasBar {...bar} />
    </div>
  );
}
