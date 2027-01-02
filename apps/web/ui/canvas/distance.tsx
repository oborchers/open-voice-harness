import { Button } from '../button';
import { inScope, scopeName } from './scope';
import type { Tile } from './tiles';
import { distances, partOf, type Distance, type Travel } from './travel';
import type { Far } from './use-far';
import type { Stack } from './use-stack';

const names: Record<Distance, string> = {
  card: 'Card',
  bench: 'Workbench',
  topic: 'Topic',
  area: 'Area',
  all: 'All',
};

/** The quiet switch at the top right between the distances. It keeps its place and its words. */
export function DistanceSwitch({ travel }: { travel: Travel }) {
  return (
    <div role="group" aria-label="View" className="ml-auto flex gap-0.5 rounded-xl bg-soft p-0.5">
      {distances.map((distance) => (
        <button
          key={distance}
          type="button"
          aria-pressed={travel.at === distance}
          disabled={!travel.open[distance] && travel.at !== distance}
          onClick={() => travel.to(distance)}
          className="min-h-9 cursor-pointer rounded-[0.625rem] px-3 text-sm text-muted disabled:cursor-default disabled:opacity-50 aria-pressed:bg-raise aria-pressed:font-semibold aria-pressed:text-ink aria-pressed:shadow-sm"
        >
          {names[distance]}
        </button>
      ))}
    </div>
  );
}

/** What waits in the part that is looked at from afar, and the way to walk through it. */
export function WorkThrough({
  far,
  stack,
  tiles,
  travel,
}: {
  far: Far;
  stack: Stack;
  tiles: Tile[];
  travel: Travel;
}) {
  if (!far.look) return null;
  const part = partOf(far.look, far.layout);
  const name = part ? scopeName(part) : undefined;
  const inside = tiles.filter((tile) => !part || inScope(tile, part));
  const count = part ? inside.reduce((sum, tile) => sum + tile.waiting, 0) : stack.total;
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
