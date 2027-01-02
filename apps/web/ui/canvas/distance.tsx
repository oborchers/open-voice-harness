import { Button } from '../button';
import { scopeName } from './scope';
import { partOf, type Travel } from './travel';
import type { Far } from './use-far';
import type { Stack } from './use-stack';

/**
 * The quiet switch at the top right between the three places. It keeps its place and its words.
 * How far the overview looks is chosen in the sidebar.
 */
export function DistanceSwitch({ travel, lying }: { travel: Travel; lying: number }) {
  const { at, open } = travel;
  const far = at !== 'card' && at !== 'bench';
  const places = [
    { name: 'Overview', pressed: far, shut: !open.all, go: travel.overview },
    { name: 'Card', pressed: at === 'card', shut: false, go: () => travel.to('card') },
    { name: 'Workbench', pressed: at === 'bench', shut: !open.bench, go: () => travel.to('bench') },
  ];
  return (
    <div role="group" aria-label="View" className="ml-auto flex gap-0.5 rounded-xl bg-soft p-0.5">
      {places.map(({ name, pressed, shut, go }) => (
        <button
          key={name}
          type="button"
          data-bench-switch={name === 'Workbench' ? '' : undefined}
          aria-pressed={pressed}
          disabled={shut && !pressed}
          onClick={go}
          className="min-h-9 cursor-pointer rounded-[0.625rem] px-3 text-sm text-muted disabled:cursor-default disabled:opacity-50 aria-pressed:bg-raise aria-pressed:font-semibold aria-pressed:text-ink aria-pressed:shadow-sm"
        >
          {name}
          {/* How much lies on the workbench, which the name of the key does not change with. */}
          {name === 'Workbench' && lying > 0 && (
            <span className="ml-1.5 text-xs tabular-nums" aria-hidden="true">
              {lying}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** What waits in the part that is looked at from afar, and the way to walk through it. */
export function WorkThrough({ far, stack, travel }: { far: Far; stack: Stack; travel: Travel }) {
  if (!far.look) return null;
  const part = partOf(far.look, far.areas);
  const name = part ? scopeName(part) : undefined;
  const count = stack.countIn(part);
  if (!count)
    return (
      <p className="truncate px-2 text-sm text-muted">
        {name ? `${name} is done.` : 'Nothing is waiting for you.'}
      </p>
    );
  return (
    <Button variant="primary" size="sm" className="h-11 min-w-0" onClick={() => travel.work(part)}>
      <span className="truncate">
        Work through {name ?? 'everything'}, {count}
      </span>
    </Button>
  );
}
