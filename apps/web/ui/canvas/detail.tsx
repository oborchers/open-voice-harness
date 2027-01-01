import type { Decision } from '@ovh/core/contracts';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../button';
import { cn } from '../cn';
import type { Ports } from '../hooks';
import { Controls, type Panel } from './answers';
import { Basis, hasBasis, Head, Reason } from './card';
import { CardMenu, type MenuEntry } from './card-menu';
import { inSeries, laterTimes, neighbours, referenced } from './model';
import { useReferencesReady } from './refs';
import { sameScope, scopeName, type Scope } from './scope';
import type { Answering, Answers } from './use-decisions';

export interface DetailProps {
  ports: Ports;
  /** The decision as the server has it now. */
  decision: Decision;
  all: Decision[];
  /** The open decisions of the stack in the order they are walked through. */
  order: string[];
  answers: Answers;
  now: number;
  inCall: boolean;
  /** The phone layout, with the keys at the bottom. */
  narrow: boolean;
  choose: (id: string) => void;
  /** Called once the server took an answer to the decision. */
  answered: (id: string, order: string[]) => void;
  /** The user opened this question, so the reader starts at it. */
  focus: boolean;
  /** The parts that this question belongs to, and the one that is walked through. */
  parts: Scope[];
  scope: Scope | undefined;
  narrowTo: (scope: Scope) => void;
  showAll: () => void;
}

/**
 * The shown question stays as it was until the user asks for the new version, so that nothing
 * changes under a finger and an answer always names what was read.
 */
function useShownVersion(ports: Ports, decision: Decision) {
  const { env } = ports;
  const [held, setHeld] = useState(decision);
  // When this version was first on a visible page with all it points to. An approval names it.
  const [seen, setSeen] = useState<{ revision: number; at: string }>();
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(new Set<string>());
  const draw = useCallback(
    (id: string) => setDrawn((all) => (all.has(id) ? all : new Set([...all, id]))),
    [],
  );
  const ready = useReferencesReady(ports, referenced(held.content), drawn);
  useEffect(() => {
    const see = () => {
      if (!ready || !env.pageVisible()) return;
      setSeen((last) =>
        last?.revision === held.revision
          ? last
          : { revision: held.revision, at: new Date().toISOString() },
      );
    };
    see();
    return env.watchPage(see);
  }, [env, ready, held.revision]);
  const newer = decision.revision !== held.revision;
  if (!newer && held !== decision) setHeld(decision);
  const { revision, content, fingerprint } = held;
  return {
    newer,
    draw,
    seenAt: seen?.revision === revision ? seen.at : undefined,
    shown: newer
      ? { ...decision, revision, content, ...(fingerprint ? { fingerprint } : {}) }
      : decision,
    update: () => setHeld(decision),
  };
}

/** What the server did with the last answer. */
function Delivery({ answers, id, taken }: { answers: Answers; id: string; taken: () => void }) {
  const { outgoing, refused } = answers.state(id);
  const retry = () => {
    const revoking = outgoing?.answer.kind === 'revoke';
    void answers.retry(id).then((accepted) => {
      if (accepted && !revoking) taken();
    });
  };
  return (
    <>
      {refused && (
        <p role="alert" className="text-sm text-warn">
          {refused}
        </p>
      )}
      <div role="status" className="text-sm">
        {outgoing && !outgoing.lost && <p className="text-muted">Sending…</p>}
        {outgoing?.lost && (
          <p className="flex flex-wrap items-center gap-2 font-medium text-warn">
            Not received yet
            <Button onClick={retry}>Try again</Button>
          </p>
        )}
      </div>
    </>
  );
}

function Steps({ order, id, choose }: Pick<DetailProps, 'order' | 'choose'> & { id: string }) {
  const { previous, next } = neighbours(order, id);
  return (
    <div className="ml-auto flex">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Previous"
        disabled={!previous}
        onClick={() => choose(previous!)}
      >
        <ChevronLeft className="size-5" aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next"
        disabled={!next}
        onClick={() => choose(next!)}
      >
        <ChevronRight className="size-5" aria-hidden="true" />
      </Button>
    </div>
  );
}

type Version = ReturnType<typeof useShownVersion>;

/** Sends answers for the shown version of the question. */
function useSend({ decision, shown, seenAt, answers, order, answered }: DetailProps & Version) {
  const { id } = decision;
  const approval = shown.content.form === 'approval';
  return {
    waitsForSight: approval && !seenAt,
    send: (answer: Answering) => {
      const walked = order;
      const proof =
        approval && answer.kind === 'answer'
          ? { shown_by: 'screen' as const, shown_revision: shown.revision, shown_at: seenAt! }
          : {};
      void answers.send(id, shown.revision, { ...answer, ...proof }).then((accepted) => {
        if (accepted && answer.kind !== 'revoke') answered(id, walked);
      });
    },
  };
}

interface Acting {
  send: (answer: Answering) => void;
  busy: boolean;
  panel: Panel;
  setPanel: (panel: Panel) => void;
}

/** What the user can do with the question, beside it or at the bottom of a phone. */
function Keys(props: DetailProps & Version & Acting) {
  const { decision, shown, newer, update, answers, order, answered, choose } = props;
  const { id } = decision;
  const draft = answers.draft(id);
  const showNew = () => {
    answers.write(id, { ...draft, picked: [], values: {} });
    update();
  };
  return (
    <div className="flex flex-col gap-2">
      {newer && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm font-medium text-warn">
          The question changed.
          <Button onClick={showNew}>Show the new version</Button>
        </p>
      )}
      <Delivery answers={answers} id={id} taken={() => answered(id, order)} />
      <Controls
        key={`${shown.state} ${shown.answer?.seq ?? 0}`}
        decision={shown}
        draft={draft}
        write={(next) => answers.write(id, next)}
        send={props.send}
        busy={props.busy}
        panel={props.panel}
        setPanel={props.setPanel}
        steps={<Steps order={order} id={id} choose={choose} />}
      />
    </div>
  );
}

/** What is rarely wanted: the other ways to not answer, and what to look at. */
function menu(props: DetailProps & Version & Acting): MenuEntry[][] {
  const { shown, busy, send, setPanel, parts, scope, narrowTo, showAll } = props;
  const open = shown.state === 'open' || shown.state === 'clarifying';
  const later = [...laterTimes(Date.now()), { label: 'Without a time', until: undefined }];
  return [
    open
      ? [
          { label: 'Add a note', run: () => setPanel('note') },
          { label: 'Ask back', run: () => setPanel('ask') },
        ]
      : [],
    open
      ? later.map(({ label, until }) => ({
          label: `Later: ${label.toLowerCase()}`,
          disabled: busy,
          run: () => send({ kind: 'later', ...(until ? { until } : {}) }),
        }))
      : [],
    [
      ...parts
        .filter((part) => !scope || !sameScope(scope, part))
        .map((part) => ({ label: `Only ${scopeName(part)}`, run: () => narrowTo(part) })),
      { label: 'Show all questions', run: showAll },
    ],
  ];
}

const column = 'min-h-0 overflow-y-auto overscroll-contain';

/** The card of a large screen: the question and its answers, and beside them what they rest on. */
function Wide({
  head,
  reason,
  keys,
  basis,
}: Record<'head' | 'reason' | 'keys' | 'basis', ReactNode>) {
  return (
    <div className={cn(column, 'flex flex-1 flex-col px-6 pb-6')}>
      <div
        className={cn(
          'decision-card @container m-auto w-full shrink-0 rounded-3xl border border-line bg-raise p-6',
          basis ? 'max-w-[110rem]' : 'max-w-xl',
        )}
      >
        <div
          className={cn(
            'grid gap-x-8 gap-y-5',
            basis && '@3xl:grid-cols-[minmax(20rem,5fr)_minmax(0,8fr)]',
          )}
        >
          <div className="sticky top-0 flex max-h-[calc(100dvh-16rem)] min-w-0 flex-col gap-3 self-start overflow-y-auto">
            {head}
            {reason}
            {keys}
          </div>
          {basis && <div className="min-w-0 @3xl:border-l @3xl:border-line @3xl:pl-8">{basis}</div>}
        </div>
      </div>
    </div>
  );
}

/** One question in full, as a card. */
export function Detail(props: DetailProps) {
  const { ports, decision, all, now, inCall, narrow, choose } = props;
  const version = useShownVersion(ports, decision);
  const { shown } = version;
  const [panel, setPanel] = useState<Panel>();
  const { send, waitsForSight } = useSend({ ...props, ...version });
  const busy = version.newer || !!props.answers.state(decision.id).outgoing || waitsForSight;
  const heading = useRef<HTMLHeadingElement>(null);
  // A question that opens by itself takes no focus from what the user writes.
  const asked = useRef(props.focus);
  useEffect(() => {
    if (asked.current) heading.current?.focus({ preventScroll: true });
  }, []);
  const open = (id: string) =>
    all.some((other) => other.id === id) ? () => choose(id) : undefined;
  const acting = { ...props, ...version, send, busy, panel, setPanel };
  const head = (
    <CardMenu groups={menu(acting)}>
      <Head decision={shown} series={inSeries(all, decision)} now={now} heading={heading} />
    </CardMenu>
  );
  const reason = <Reason decision={shown} now={now} />;
  const basis = hasBasis(shown) ? (
    <Basis ports={ports} decision={shown} inCall={inCall} drawn={version.draw} open={open} />
  ) : null;
  const keys = <Keys {...acting} />;
  return (
    <section aria-label="Question" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {narrow ? (
        <>
          <div className={cn(column, 'flex flex-1 flex-col gap-3 px-4 py-3')}>
            {head}
            {reason}
            {basis}
          </div>
          <div className={cn(column, 'max-h-[55%] shrink-0 border-t border-line px-4 py-3')}>
            {keys}
          </div>
        </>
      ) : (
        <Wide {...{ head, reason, basis, keys }} />
      )}
    </section>
  );
}
