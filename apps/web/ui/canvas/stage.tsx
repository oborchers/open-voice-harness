import type { Decision } from '@ovh/core/contracts';
import { useState, type ReactNode } from 'react';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Skeleton } from '../skeleton';
import { BenchThings } from './bench-things';
import { cardLayer, still } from './camera';
import { Detail, partEntries, Steps } from './detail';
import { Frame } from './frame';
import { referenced } from './model';
import { ReadingCard } from './reading-card';
import { useSettled } from './refs';
import { DocumentRows, SheetCard } from './documents';
import { FileCard } from './file-card';
import { useSendTo } from './send-menu';
import { called, sentLine, type Handing } from './use-handing';
import { DecisionList } from './list';
import { OverviewLines } from './overview';
import { LayContext, type Lay } from './parts';
import { Ride, useRegistered } from './ride';
import { scopeName } from './scope';
import { tileId } from './tiles';
import { windowKey, type Bench } from './use-bench';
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
  /** The workbench is the view: only the question that lies there shows. */
  laid?: boolean;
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
  const { ports, answers, stack, narrow, inCall, away, laid, handing } = props;
  const { decision, sheet, query, listed, documents, parts, scope, narrowTo, order } = stack;
  const showAll = () => stack.list(true);
  const { artifact, file } = stack;
  if (listed) return <FullList stack={stack} narrow={narrow} />;
  if (file)
    return (
      <FileCard
        key={file}
        {...{ ports, narrow, handing }}
        id={file}
        back={() => stack.choose(undefined)}
      />
    );
  if (artifact)
    return (
      <ReadingCard
        key={artifact}
        {...{ ports, narrow, inCall, handing }}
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
  // On an empty workbench, or one without a question, there is nothing more to say.
  if (laid) return null;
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

/**
 * The question of the workbench, which need not be the card's. While the card's question is on
 * its way there it is shown already, so that its pages load only once.
 */
function questionThere(bench: Bench, { all, decision }: Stack) {
  const coming = decision && bench.laying === tileId(decision);
  const ref = coming ? bench.laying : bench.question;
  const members = all.filter((one) => tileId(one) === ref).sort(bySeries);
  // The parts on the server are those of this member, also where the card shows another.
  return members.find(waitsFor) ?? members[0] ?? (coming ? decision : undefined);
}

const waitsFor = ({ state }: Decision) => state === 'open' || state === 'clarifying';

/** The order of a series: by position, then by arrival. */
const bySeries = (a: Decision, b: Decision) =>
  (a.content.series?.position ?? 0) - (b.content.series?.position ?? 0) ||
  a.created_at.localeCompare(b.created_at);

/**
 * What the stage shows while the workbench is the view: its question and nothing of the stack.
 * Whatever leads to another card or to the list leaves the workbench first.
 */
const onWorkbench = (stack: Stack, bench: Bench, leave: () => void): Stack => ({
  ...stack,
  decision: questionThere(bench, stack),
  sheet: undefined,
  artifact: undefined,
  file: undefined,
  listed: false,
  asked: false,
  choose: (id) => (leave(), stack.choose(id)),
  list: (listed) => (leave(), stack.list(listed)),
  narrowTo: (part) => (leave(), stack.narrowTo(part)),
});

/** The question with the windows of its parts. */
function layOf(
  bench: Bench,
  { decision }: Stack,
  card: (id: string) => void,
  sending: NonNullable<Lay['sending']>,
): Lay | undefined {
  if (!decision) return;
  const ref = tileId(decision);
  const window = (part: string) =>
    bench.windows.find(({ key }) => key === windowKey(ref, part === 'question' ? '' : part));
  return { bench, window, card: () => card(decision.id), sending };
}

/** "Send to" and where it went, for the window of the question on the workbench. */
function useQuestionSending(handing: Handing, ref: string | undefined) {
  const thing = ref === undefined ? undefined : handing.thing(ref);
  const { more, dialog } = useSendTo(thing, handing);
  const sent = thing?.sent && sentLine(thing.sent, called(handing.recipients, thing.sent.to));
  return { window: { more, sent }, dialog };
}

/** The things of the workbench, which stay once they were looked at, so that nothing reloads. */
function Things(props: {
  ports: Ports;
  bench: Bench;
  inCall: boolean;
  handing: Handing;
  shown: boolean;
}) {
  const [visited, setVisited] = useState(false);
  if (props.shown && !visited) setVisited(true);
  if (!visited) return null;
  return (
    <div className={props.shown ? 'contents' : 'hidden'}>
      <BenchThings {...props} />
    </div>
  );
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
  bench: Bench;
}

/** The middle of the canvas. A large screen places it and keeps the counter with it. */
export function Stage({ counter, far, field, bench, ...props }: Large) {
  const laid = !props.narrow && props.answers.bench.shown;
  const leave = () => props.answers.bench.show(false);
  const stack = laid ? onWorkbench(props.stack, bench, leave) : props.stack;
  const card = (id: string) => (leave(), props.stack.open(id));
  const { decision, sheet, artifact, file, listed } = stack;
  const shown = sheet ?? decision;
  const settled = useSettled(props.ports, decision ? referenced(decision.content) : []);
  const laidRef = laid && decision ? tileId(decision) : undefined;
  const sending = useQuestionSending(props.handing, laidRef);
  useRegistered(far.element, far.at, !!far.look);
  if (props.narrow) return <Middle {...props} />;
  return (
    <LayContext.Provider value={laid ? layOf(bench, stack, card, sending.window) : undefined}>
      <div
        ref={far.stage}
        data-stage=""
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <CardLayer far={far}>
          <Frame
            counter={counter}
            surface={laid}
            place={listed ? '' : `${file ?? artifact ?? shown?.id ?? 'none'} ${settled}`}
          >
            <World distance={laid ? 'bench' : 'card'}>
              <Middle {...props} stack={stack} laid={laid} away={!!far.look} />
            </World>
            <Things
              ports={props.ports}
              bench={bench}
              inCall={props.inCall}
              handing={props.handing}
              shown={laid}
            />
          </Frame>
        </CardLayer>
        {field}
        {sending.dialog}
      </div>
    </LayContext.Provider>
  );
}
