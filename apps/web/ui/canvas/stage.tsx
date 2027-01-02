import type { ReactNode } from 'react';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Skeleton } from '../skeleton';
import { BenchKeys, LaidBeside } from './bench-extras';
import { cardLayer, still } from './camera';
import { Detail, partEntries, Steps } from './detail';
import { Frame } from './frame';
import { referenced } from './model';
import { ReadingCard } from './reading-card';
import { useSettled } from './refs';
import { DocumentRows, SheetCard } from './documents';
import { FileCard } from './file-card';
import type { Handing } from './use-handing';
import { DecisionList } from './list';
import { OverviewLines } from './overview';
import { BenchContext, card, type Bench } from './parts';
import { Ride, useRegistered } from './ride';
import { scopeName } from './scope';
import type { Answers } from './use-decisions';
import type { Far } from './use-far';
import type { Stack } from './use-stack';
import { World } from './world';

interface StageProps {
  ports: Ports;
  answers: Answers;
  stack: Stack;
  narrow: boolean;
  inCall: boolean;
  handing: Handing;
  /** The user looks from afar, where no card shows anything. */
  away?: boolean;
}

/** The counter of a large screen, which stands above whatever the middle shows. */
interface Placing {
  counter: ReactNode;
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
  const { scope, total, narrowTo, documents } = stack;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-4 text-center">
      {documents.isError && (
        <p role="alert" className="flex items-center gap-2 text-sm text-warn">
          The sheets could not be loaded.
          <Button onClick={() => void documents.refetch()}>Try again</Button>
        </p>
      )}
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
  const { value, now, open, total, scope, narrowTo, overview, documents } = stack;
  return (
    <div data-list className={narrow ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain' : ''}>
      <div className="mx-auto max-w-2xl">
        {narrow && <OverviewLines value={overview} total={total} scope={scope} choose={narrowTo} />}
        {/* The list opens from the counter, which is there once the questions are. */}
        <DecisionList lists={value!} choose={(decision) => open(decision.id)} now={now} />
        <DocumentRows query={documents} choose={open} />
      </div>
    </div>
  );
}

/** What the middle of the canvas holds: one card, the full list or that nothing is left. */
function Middle(props: StageProps) {
  const { ports, answers, stack, narrow, inCall, away } = props;
  const { decision, sheet, query, listed, documents, parts, scope, narrowTo, order } = stack;
  const showAll = () => stack.list(true);
  const { artifact, file } = stack;
  if (listed) return <FullList stack={stack} narrow={narrow} />;
  if (file)
    return (
      <FileCard
        key={file}
        {...{ ports, narrow, handing: props.handing }}
        id={file}
        back={() => stack.choose(undefined)}
      />
    );
  if (artifact)
    return (
      <ReadingCard
        key={artifact}
        {...{ ports, narrow, inCall, handing: props.handing }}
        id={artifact}
        back={() => stack.choose(undefined)}
      />
    );
  if (sheet)
    return (
      <SheetCard
        key={sheet.id}
        ports={ports}
        sheet={sheet}
        narrow={narrow}
        focus={stack.asked}
        steps={<Steps order={order} id={sheet.id} choose={stack.choose} />}
        menu={[partEntries({ parts, scope, narrowTo, showAll })]}
        open={stack.open}
        seen={() => stack.answered(sheet.id, order)}
      />
    );
  if (decision)
    return (
      <Detail
        key={decision.id}
        ports={ports}
        decision={decision}
        all={stack.all}
        order={order}
        answers={answers}
        now={stack.now}
        inCall={inCall}
        narrow={narrow}
        choose={stack.choose}
        focus={stack.asked}
        {...(away && { away })}
        answered={stack.answered}
        parts={parts}
        scope={scope}
        narrowTo={narrowTo}
        showAll={showAll}
      />
    );
  if (query.isError && !query.data) return <LoadFailed retry={() => void query.refetch()} />;
  // Nothing is said about being done before both have answered.
  if (!query.data || documents.isPending)
    return (
      <div className="flex-1">
        <Skeleton className="m-4 h-12 w-2/3" />
      </div>
    );
  return <Done stack={stack} />;
}

/** The workbench of the shown question. It is there also while the question is a card. */
function useShownBench({ ports, answers, stack }: StageProps): Bench {
  const { decision, sheet, artifact, file, listed } = stack;
  if (!decision || sheet || artifact || file || listed) return card;
  const { id } = decision;
  return {
    on: answers.bench.on(id),
    // The card says these two for the version that it shows.
    removable: false,
    rests: [],
    layout: answers.bench.layout(id),
    change: (next) => answers.bench.change(id, next),
    extras: <LaidBeside ports={ports} />,
  };
}

/** The card with all that lies on it, drawn into its tile while the user looks from afar. */
function CardLayer({ far, children }: { far: Far; children: ReactNode }) {
  const { look, at } = far;
  return (
    <Ride
      className="flex min-h-0 flex-1 flex-col"
      away={!!look}
      camera={look ? cardLayer(still, at) : undefined}
    >
      {children}
    </Ride>
  );
}

interface Large extends StageProps, Placing {
  far: Far;
  /** The world seen from afar, which lies over the card. */
  field: ReactNode;
}

/** The middle of the canvas. A large screen places it and keeps the counter with it. */
export function Stage({ counter, far, field, ...props }: Large) {
  const { decision, sheet, artifact, file, listed } = props.stack;
  const shown = sheet ?? decision;
  const settled = useSettled(props.ports, decision ? referenced(decision.content) : []);
  const bench = useShownBench(props);
  useRegistered(far.element, far.at, !!far.look);
  if (props.narrow) return <Middle {...props} />;
  return (
    <BenchContext.Provider value={bench}>
      <div
        ref={far.stage}
        data-stage=""
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <CardLayer far={far}>
          <Frame
            counter={counter}
            place={listed ? '' : `${file ?? artifact ?? shown?.id ?? 'none'} ${settled}`}
          >
            <World distance={bench.on ? 'bench' : 'card'}>
              <Middle {...props} away={!!far.look} />
            </World>
          </Frame>
          {bench.on && decision && <BenchKeys ports={props.ports} decision={decision} />}
        </CardLayer>
        {field}
      </div>
    </BenchContext.Provider>
  );
}
