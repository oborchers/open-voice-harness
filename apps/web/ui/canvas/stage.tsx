import { Button } from '../button';
import type { Ports } from '../hooks';
import { Skeleton } from '../skeleton';
import { Detail } from './detail';
import { DecisionList } from './list';
import { OverviewLines } from './overview';
import { scopeName } from './scope';
import type { Answers } from './use-decisions';
import type { Stack } from './use-stack';

interface StageProps {
  ports: Ports;
  answers: Answers;
  stack: Stack;
  narrow: boolean;
  inCall: boolean;
}

function LoadFailed({ retry }: { retry: () => void }) {
  return (
    <p role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-warn">
      The questions could not be loaded.
      <Button onClick={retry}>Try again</Button>
    </p>
  );
}

/** Nothing is left: of the part that was walked through, or at all. */
function Done({ stack }: { stack: Stack }) {
  const { scope, total, narrowTo } = stack;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-4 text-center">
      <p className="text-2xl text-muted">
        {scope && total ? `${scopeName(scope)} is done.` : 'Nothing is waiting for you.'}
      </p>
      {scope && total > 0 && (
        <Button variant="primary" onClick={() => narrowTo(undefined)}>
          Continue with everything else, {total} left
        </Button>
      )}
    </div>
  );
}

/** Every question, whatever part is walked through. A phone picks the part here. */
function FullList({ stack, narrow }: Pick<StageProps, 'stack' | 'narrow'>) {
  const { value, now, open, total, scope, narrowTo, overview } = stack;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-2xl">
        {narrow && <OverviewLines value={overview} total={total} scope={scope} choose={narrowTo} />}
        {/* The list opens from the counter, which is there once the questions are. */}
        <DecisionList
          lists={value!}
          selected={undefined}
          choose={(decision) => open(decision.id)}
          now={now}
        />
      </div>
    </div>
  );
}

/** The middle of the canvas: one card, the full list or the word that nothing is left. */
export function Stage({ ports, answers, stack, narrow, inCall }: StageProps) {
  const { decision, query, listed } = stack;
  if (listed) return <FullList stack={stack} narrow={narrow} />;
  if (decision)
    return (
      <Detail
        key={decision.id}
        ports={ports}
        decision={decision}
        all={stack.all}
        order={stack.order}
        answers={answers}
        now={stack.now}
        inCall={inCall}
        narrow={narrow}
        choose={stack.choose}
        focus={stack.asked}
        answered={stack.answered}
        parts={stack.parts}
        scope={stack.scope}
        narrowTo={stack.narrowTo}
        showAll={() => stack.list(true)}
      />
    );
  if (!query.data)
    return (
      <div className="flex-1">
        {query.isError ? (
          <LoadFailed retry={() => void query.refetch()} />
        ) : (
          <Skeleton className="m-4 h-12 w-2/3" />
        )}
      </div>
    );
  return <Done stack={stack} />;
}
