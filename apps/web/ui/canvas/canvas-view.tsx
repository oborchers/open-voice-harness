import { PanelLeft } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';
import { fitVisualViewport } from '../../platform/visual-viewport';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { useLayer } from '../layers';
import { CanvasBar, type BarProps } from './bar';
import { DistanceSwitch } from './distance';
import { OverviewLines } from './overview';
import { Progress } from './progress';
import { scopeName } from './scope';
import { Stage } from './stage';
import type { Answers } from './use-decisions';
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

/** What waits for the user, one card at a time, with the overview beside it. */
export function CanvasView(props: CanvasViewProps) {
  const { ports, answers, narrow, signedIn, inCall, leave, status, bar } = props;
  const stack = useStack(ports, answers, signedIn);
  const { follow } = stack;
  const following = useCallback(({ ref, only }: Presented) => follow(ref, only), [follow]);
  useFollowCall(inCall ? following : undefined, true);
  const canvas = useFittedCanvas();
  useLayer(() => stack.list(false), stack.listed);
  const counter = <Counter stack={stack} above={!narrow} />;
  return (
    <div
      ref={canvas}
      className="fixed inset-x-0 top-[var(--visible-top,0px)] flex h-[var(--visible-height,100dvh)] flex-col bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink"
    >
      <header className="flex min-h-14 shrink-0 items-center gap-2 px-2">
        <Button variant="ghost" size="sm" className="h-11 px-2" onClick={leave}>
          <PanelLeft className="size-5" aria-hidden="true" />
          <span className={narrow ? 'sr-only' : undefined}>Conversations</span>
        </Button>
        <h1 className="sr-only">Canvas</h1>
        {narrow && counter}
        {!narrow && <DistanceSwitch bench={answers.bench} stack={stack} />}
      </header>
      {status}
      <div className="flex min-h-0 flex-1">
        {!narrow && (
          <div className="w-60 shrink-0 overflow-y-auto overscroll-contain border-r border-line">
            <OverviewLines
              value={stack.overview}
              total={stack.total}
              scope={stack.scope}
              choose={stack.narrowTo}
            />
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Stage {...{ ports, answers, stack, narrow, inCall, counter }} />
        </div>
      </div>
      <CanvasBar {...bar} />
    </div>
  );
}
