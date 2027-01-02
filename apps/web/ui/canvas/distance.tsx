import type { BenchStore } from './use-bench';
import type { Stack } from './use-stack';
import type { Distance } from './world';

const levels: [Distance, string][] = [
  ['card', 'Card'],
  ['bench', 'Workbench'],
];

/** The quiet switch at the top right between the card and the workbench. */
export function DistanceSwitch({ bench, stack }: { bench: BenchStore; stack: Stack }) {
  const { decision, sheet, listed } = stack;
  // Only a question can be taken apart. The switch keeps its place without one.
  const id = sheet || listed ? undefined : decision?.id;
  const value: Distance = id && bench.on(id) ? 'bench' : 'card';
  return (
    <div role="group" aria-label="View" className="ml-auto flex gap-0.5 rounded-xl bg-soft p-0.5">
      {levels.map(([level, label]) => (
        <button
          key={level}
          type="button"
          aria-pressed={value === level}
          disabled={level === 'bench' && !id}
          onClick={() => id && bench.show(id, level === 'bench')}
          className="min-h-9 cursor-pointer rounded-[0.625rem] px-3 text-sm text-muted disabled:cursor-default disabled:opacity-50 aria-pressed:bg-raise aria-pressed:font-semibold aria-pressed:text-ink aria-pressed:shadow-sm"
        >
          {label}
        </button>
      ))}
    </div>
  );
}
