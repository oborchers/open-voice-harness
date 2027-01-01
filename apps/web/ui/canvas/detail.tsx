import type { Decision } from '@ovh/core/contracts';
import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Controls } from './answers';
import { Card } from './card';
import { inSeries, neighbours, referenced } from './model';
import { useReferencesReady } from './refs';
import type { Answering, Answers } from './use-decisions';

export interface DetailProps {
  ports: Ports;
  /** The decision as the server has it now. */
  decision: Decision;
  all: Decision[];
  /** The open decisions in the order they are walked through. */
  order: string[];
  answers: Answers;
  now: number;
  inCall: boolean;
  /** Present on a phone, where the decision covers the list. */
  back: (() => void) | undefined;
  choose: (id: string) => void;
  /** Called once the server took an answer to the decision. */
  answered: (id: string, order: string[]) => void;
  /** The narrow call bar below a decision that covers the phone. */
  callBar: ReactNode;
  /** The user opened this question, so the reader starts at it. */
  focus: boolean;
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
    <div className="flex gap-2">
      <Button
        variant="ghost"
        className="flex-1"
        disabled={!previous}
        onClick={() => choose(previous!)}
      >
        Previous
      </Button>
      <Button variant="ghost" className="flex-1" disabled={!next} onClick={() => choose(next!)}>
        Next
      </Button>
    </div>
  );
}

/** The keys under the card, in reach of a thumb. */
function Keys(props: DetailProps & ReturnType<typeof useShownVersion>) {
  const { decision, shown, newer, seenAt, update, answers, order, answered, choose } = props;
  const { id } = decision;
  const draft = answers.draft(id);
  const approval = shown.content.form === 'approval';
  const send = (answer: Answering) => {
    const walked = order;
    const proof =
      approval && answer.kind === 'answer'
        ? { shown_by: 'screen' as const, shown_revision: shown.revision, shown_at: seenAt! }
        : {};
    void answers.send(id, shown.revision, { ...answer, ...proof }).then((accepted) => {
      if (accepted && answer.kind !== 'revoke') answered(id, walked);
    });
  };
  const showNew = () => {
    answers.write(id, { ...draft, picked: [], values: {} });
    update();
  };
  return (
    <div className="max-h-[55%] shrink-0 overflow-y-auto overscroll-contain border-t border-line px-4 py-3">
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        {newer && (
          <p
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm font-medium text-warn"
          >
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
          send={send}
          busy={newer || !!answers.state(id).outgoing || (approval && !seenAt)}
        />
        <Steps order={order} id={id} choose={choose} />
      </div>
    </div>
  );
}

/** One question in full, with its answers below. */
export function Detail(props: DetailProps) {
  const { ports, decision, all, order, now, inCall, back, choose, callBar } = props;
  const version = useShownVersion(ports, decision);
  const heading = useRef<HTMLHeadingElement>(null);
  // A question that opens by itself beside the list takes no focus from what the user writes.
  const asked = useRef(props.focus);
  useEffect(() => {
    if (asked.current) heading.current?.focus({ preventScroll: true });
  }, []);
  const at = order.indexOf(decision.id);
  const open = (id: string) =>
    all.some((other) => other.id === id) ? () => choose(id) : undefined;
  return (
    <section
      aria-label="Question"
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${back ? 'pb-[env(safe-area-inset-bottom)]' : ''}`}
    >
      {back && (
        <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 px-2">
          <Button variant="ghost" size="sm" className="h-11 px-2" onClick={back}>
            <ChevronLeft className="size-5" aria-hidden="true" /> Back
          </Button>
          {at >= 0 && (
            <span className="pr-2 text-sm text-muted">
              {at + 1} of {order.length}
            </span>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        <div className="mx-auto max-w-2xl">
          <Card
            ports={ports}
            decision={version.shown}
            series={inSeries(all, decision)}
            now={now}
            inCall={inCall}
            drawn={version.draw}
            heading={heading}
            open={open}
          />
        </div>
      </div>
      <Keys {...props} {...version} />
      {callBar}
    </section>
  );
}
