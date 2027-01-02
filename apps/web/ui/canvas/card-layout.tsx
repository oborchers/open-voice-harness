import type { ReactNode } from 'react';
import { cn } from '../cn';
import { Piece, useLay } from './parts';

const column = 'min-h-0 overflow-y-auto overscroll-contain';

interface Parts {
  /** Who asks and what. */
  head: ReactNode;
  /** What the sender says about it, and where it stands. */
  reason?: ReactNode;
  keys: ReactNode;
  /** What there is to look at. Without it the card stays narrow. */
  basis: ReactNode;
  /** A long question gets more width. */
  long?: boolean | undefined;
}

/** On the card the question stays in sight while its basis scrolls past. */
const side =
  'sticky top-0 flex max-h-[calc(100dvh-16rem)] min-w-0 flex-col gap-3 self-start overflow-y-auto';

/** The two columns of a card, or the question alone. */
const columns = (basis: ReactNode, long: boolean | undefined) =>
  cn(
    'grid gap-x-8 gap-y-5',
    basis &&
      (long
        ? '@3xl:grid-cols-[minmax(20rem,1fr)_minmax(0,1fr)]'
        : '@3xl:grid-cols-[minmax(20rem,5fr)_minmax(0,8fr)]'),
  );

/**
 * The card of a large screen. On the workbench the same elements stand: the frame around them
 * is gone and each part is a window of its own.
 */
function WideCard({ label, head, reason, keys, basis, long }: Parts & { label: string }) {
  const on = !!useLay();
  return (
    <section
      aria-label={label}
      data-wide={basis ? '' : undefined}
      data-long={long && !basis ? '' : undefined}
      data-bench={on ? '' : undefined}
      className={cn(
        'canvas-card decision-card',
        on ? 'contents' : '@container w-full rounded-3xl border border-line bg-raise p-6',
      )}
    >
      <div className={on ? 'contents' : columns(basis, long)}>
        <Piece id="question" name="Question" padded className={side}>
          {head}
          {reason}
          {keys}
        </Piece>
        {basis && (
          <div className={on ? 'contents' : 'min-w-0 @3xl:border-l @3xl:border-line @3xl:pl-8'}>
            {basis}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * A card: on a large screen the question and its keys, and beside them what they rest on; on a
 * phone everything in one column with the keys at the bottom.
 */
export function CardLayout({
  narrow,
  label,
  head,
  reason,
  keys,
  basis,
  long,
}: Parts & { narrow: boolean; label: string }) {
  if (narrow)
    return (
      <section aria-label={label} className="canvas-card flex min-h-0 min-w-0 flex-1 flex-col">
        <div className={cn(column, 'flex flex-1 flex-col gap-3 px-4 py-3')}>
          {head}
          {reason}
          {basis}
        </div>
        <div className={cn(column, 'max-h-[55%] shrink-0 border-t border-line px-4 py-3')}>
          {keys}
        </div>
      </section>
    );
  return <WideCard {...{ label, head, reason, keys, basis, long }} />;
}
