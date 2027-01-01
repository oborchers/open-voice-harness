import { Button } from '../button';
import { cn } from '../cn';

export interface ProgressProps {
  left: number;
  /** The part that is walked through, if not all of it. */
  within: string | undefined;
  /** How many answers were given since the canvas was opened. */
  given: number;
  /** The full list is open. */
  listed: boolean;
  toggle: () => void;
  /** Takes the last answer back. Absent once its sender has read it. */
  undo: (() => void) | undefined;
}

/** How far the user has come. The counter is the way to the full list. */
export function Progress({ left, within, given, listed, toggle, undo }: ProgressProps) {
  const share = left + given ? Math.round((100 * given) / (left + given)) : 100;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <div aria-hidden="true" className="h-0.5 min-w-8 flex-1 overflow-hidden rounded-full bg-line">
        <div className="h-full bg-muted" style={{ width: `${share}%` }} />
      </div>
      {/* It keeps its room, so nothing moves when an answer can be taken back. */}
      <Button
        variant="ghost"
        className={cn('h-11 px-3', !undo && 'invisible')}
        disabled={!undo}
        onClick={undo}
      >
        Undo
      </Button>
      <Button
        variant="ghost"
        className="h-11 min-w-0 px-2 tabular-nums"
        aria-expanded={listed}
        onClick={toggle}
      >
        <span className="truncate">
          {left} left{within ? ` in ${within}` : ''}
        </span>
      </Button>
    </div>
  );
}
