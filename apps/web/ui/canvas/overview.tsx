import { cn } from '../cn';
import { sameScope, type Group, type Overview, type Scope } from './scope';

interface Picking {
  scope: Scope | undefined;
  choose: (scope: Scope | undefined) => void;
}

function Line({
  group,
  kind,
  pressed,
  choose,
}: {
  group: Pick<Group, 'name' | 'count'>;
  kind: 'all' | 'area' | 'topic';
  pressed: boolean;
  choose: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        'flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left hover:bg-soft',
        kind === 'topic' ? 'pl-6 text-sm text-muted' : 'font-semibold',
        pressed && 'bg-soft text-ink',
      )}
      onClick={choose}
    >
      <span className="min-w-0 flex-1 truncate">{group.name}</span>
      <span className="tabular-nums">{group.count || ''}</span>
    </button>
  );
}

/** What waits, by area and topic. A line makes its questions the stack that is walked through. */
export function OverviewLines({
  value: { areas, topics },
  total,
  scope,
  choose,
}: Picking & { value: Overview; total: number }) {
  const line = (group: Group, kind: 'area' | 'topic') => (
    <Line
      key={`${group.scope.area ?? ''}/${group.scope.topic ?? ''}/${kind}`}
      group={group}
      kind={kind}
      pressed={!!scope && sameScope(scope, group.scope)}
      choose={() => choose(group.scope)}
    />
  );
  return (
    <nav aria-label="Overview" className="flex flex-col gap-0.5 p-2">
      <Line
        group={{ name: 'Everything', count: total }}
        kind="all"
        pressed={!scope}
        choose={() => choose(undefined)}
      />
      {areas.map((area) => (
        <div key={area.name} className="mt-2">
          {line(area, 'area')}
          {area.topics.map((topic) => line(topic, 'topic'))}
        </div>
      ))}
      {topics.length > 0 && <div className="mt-2">{topics.map((t) => line(t, 'topic'))}</div>}
    </nav>
  );
}
