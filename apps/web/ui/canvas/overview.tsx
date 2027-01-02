import { useState } from 'react';
import { cn } from '../cn';
import {
  capped,
  crowded,
  gathered,
  sameScope,
  type Group,
  type Overview,
  type Scope,
} from './scope';

interface Picking {
  scope: Scope | undefined;
  choose: (scope: Scope | undefined) => void;
}

const row = 'flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left';
const below = 'pl-6 text-sm text-muted';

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
        row,
        'hover:bg-soft',
        kind === 'topic' ? below : 'font-semibold',
        pressed && 'bg-soft text-ink',
      )}
      onClick={choose}
    >
      <span className="min-w-0 flex-1 truncate">{group.name}</span>
      <span className="tabular-nums">{group.count || ''}</span>
    </button>
  );
}

const lineOf = (group: Group, kind: 'area' | 'topic', { scope, choose }: Picking) => (
  <Line
    key={`${group.scope.area ?? ''}/${group.scope.topic ?? ''}/${kind}`}
    group={group}
    kind={kind}
    pressed={!!scope && sameScope(scope, group.scope)}
    choose={() => choose(group.scope)}
  />
);

/** The topics of the chosen part. The rest comes on request and folds again with the part. */
function Topics({ topics, ...picking }: Picking & { topics: Group[] }) {
  const [every, setEvery] = useState(false);
  const shown = every ? topics : capped(topics, picking.scope);
  return (
    <>
      {shown.map((topic) => lineOf(topic, 'topic', picking))}
      {shown.length < topics.length && (
        <button
          type="button"
          className={cn(row, below, 'hover:bg-soft')}
          onClick={() => setEvery(true)}
        >
          {topics.length - shown.length} more
        </button>
      )}
    </>
  );
}

/** What no area holds: its topics one by one, or together under "Other". */
function Loose({ value, ...picking }: Picking & { value: Overview }) {
  const { topics } = value;
  const { scope, choose } = picking;
  if (!topics.length) return null;
  if (!crowded(value))
    return <div className="mt-2">{topics.map((topic) => lineOf(topic, 'topic', picking))}</div>;
  if (!gathered(value))
    return (
      <div className="mt-2">
        <Topics topics={topics} {...picking} />
      </div>
    );
  const count = topics.reduce((sum, topic) => sum + topic.count, 0);
  return (
    <div className="mt-2">
      <Line
        group={{ name: 'Other', count }}
        kind="area"
        pressed={!!scope && (sameScope(scope, {}) || sameScope(scope, { topic: '' }))}
        choose={() => choose({})}
      />
      {scope && scope.area === undefined && (
        <Topics topics={topics.filter((topic) => topic.scope.topic)} {...picking} />
      )}
    </div>
  );
}

/** What waits, by area and topic. A line makes its questions the stack that is walked through. */
export function OverviewLines({
  value,
  total,
  scope,
  choose,
}: Picking & { value: Overview; total: number }) {
  const picking = { scope, choose };
  const all = !crowded(value);
  return (
    <nav aria-label="Overview" className="flex flex-col gap-0.5 p-2">
      <Line
        group={{ name: 'Everything', count: total }}
        kind="all"
        pressed={!scope}
        choose={() => choose(undefined)}
      />
      {value.areas.map((area) => (
        <div key={area.name} className="mt-2">
          {lineOf(area, 'area', picking)}
          {all && area.topics.map((topic) => lineOf(topic, 'topic', picking))}
          {!all && scope && sameScope({ area: scope.area }, area.scope) && (
            <Topics topics={area.topics} {...picking} />
          )}
        </div>
      ))}
      <Loose value={value} {...picking} />
    </nav>
  );
}
