import type { Decision } from '@ovh/core/contracts';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Controls, type Panel } from './answers';
import { Basis, hasBasis, Head, Reason } from './card';
import { CardLayout } from './card-layout';
import { CardMenu, type MenuEntry } from './card-menu';
import { useFeedback, type GiveFeedback } from './desk';
import { tileId } from './tiles';
import { inSeries, laterTimes, neighbours, questionSize, referenced } from './model';
import { useLay } from './parts';
import { useUnshown } from './refs';
import { useUnseen } from './unseen';
import { useShownReport } from './use-presented';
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
  /** The user looks from afar, so the card shows nothing. */
  away?: boolean;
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
function useShownVersion(decision: Decision) {
  const [held, setHeld] = useState(decision);
  const newer = decision.revision !== held.revision;
  if (!newer && held !== decision) setHeld(decision);
  const { revision, content, fingerprint } = held;
  return {
    newer,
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

export function Steps({
  order,
  id,
  choose,
}: Pick<DetailProps, 'order' | 'choose'> & { id: string }) {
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
function useSend(
  { decision, shown, answers, order, answered }: DetailProps & Version,
  unseen: ReturnType<typeof useUnseen>,
) {
  const { id } = decision;
  return (answer: Answering) => {
    // What an approval covers and does not show is brought into sight instead; nothing is sent.
    if (answer.kind === 'answer' && unseen.hidden) return unseen.reveal();
    const walked = order;
    // An approval is one tap: the tap itself says that this version was on the screen.
    const proof =
      shown.content.form === 'approval' && answer.kind === 'answer'
        ? {
            shown_by: 'screen' as const,
            shown_revision: shown.revision,
            shown_at: new Date().toISOString(),
          }
        : {};
    void answers.send(id, shown.revision, { ...answer, ...proof }).then((accepted) => {
      if (accepted && answer.kind !== 'revoke') answered(id, walked);
    });
  };
}

interface Acting {
  send: (answer: Answering) => void;
  busy: boolean;
  panel: Panel;
  setPanel: (panel: Panel) => void;
  /** How much of what an approval points to is not on the card. */
  unshown: number;
  /** What it covers was not all in sight, so the card shows it and nothing was sent yet. */
  brought: boolean;
  /** On the workbench: no walk through the cards from here. */
  laid: boolean;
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
      {props.brought && (
        <p role="status" className="text-sm font-medium text-warn">
          This is all that your answer covers. Press your answer again.
        </p>
      )}
      {shown.content.form === 'approval' && props.unshown > 0 && (
        <p className="text-sm text-muted">
          {props.unshown === 1 ? 'One attachment' : `${props.unshown} attachments`} could not be
          shown.
        </p>
      )}
      <Controls
        key={`${shown.state} ${shown.answer?.seq ?? 0}`}
        decision={shown}
        draft={draft}
        write={(next) => answers.write(id, next)}
        send={props.send}
        busy={props.busy}
        panel={props.panel}
        setPanel={props.setPanel}
        steps={props.laid ? null : <Steps order={order} id={id} choose={choose} />}
      />
    </div>
  );
}

/** The entries that walk through a part of the cards or show all of them. */
export function partEntries({
  parts,
  scope,
  narrowTo,
  showAll,
}: Pick<DetailProps, 'parts' | 'scope' | 'narrowTo' | 'showAll'>): MenuEntry[] {
  return [
    ...parts
      .filter((part) => !scope || !sameScope(scope, part))
      .map((part) => ({ label: `Only ${scopeName(part)}`, run: () => narrowTo(part) })),
    { label: 'Show all questions', run: showAll },
  ];
}

/** Feedback on an open question, where there is a workbench to write it on. */
function feedbackEntry(decision: Decision, give: GiveFeedback | undefined): MenuEntry[] {
  if (!give) return [];
  const { question, topic } = decision.content;
  return [{ label: 'Give feedback', run: () => give(tileId(decision), question, topic) }];
}

/** What is rarely wanted: the other ways to not answer, and what to look at. */
function menu(
  props: DetailProps & Version & Acting,
  give: GiveFeedback | undefined,
): MenuEntry[][] {
  const { shown, busy, send, setPanel } = props;
  const open = shown.state === 'open' || shown.state === 'clarifying';
  const later = [...laterTimes(Date.now()), { label: 'Without a time', until: undefined }];
  return [
    open ? [{ label: 'Ask back', run: () => setPanel('ask') }, ...feedbackEntry(shown, give)] : [],
    open
      ? later.map(({ label, until }) => ({
          // A weekday keeps its capital letter.
          label: `Later: ${label.replace(/^(In|Tomorrow|Without)/, (word) => word.toLowerCase())}`,
          disabled: busy,
          run: () => send({ kind: 'later', ...(until ? { until } : {}) }),
        }))
      : [],
    partEntries(props),
  ];
}

/** One question in full, as a card. */
export function Detail(props: DetailProps) {
  const { ports, decision, all, now, inCall, narrow, choose } = props;
  const version = useShownVersion(decision);
  const { shown } = version;
  const laid = !!useLay();
  const feedback = useFeedback();
  const unseen = useUnseen(shown);
  // What is reported is what stands on the card, not a newer version that waits for its key.
  useShownReport(ports, shown, !props.away && !unseen.hidden);
  const [panel, setPanel] = useState<Panel>();
  const send = useSend({ ...props, ...version }, unseen);
  const busy = version.newer || !!props.answers.state(decision.id).outgoing;
  const unshown = useUnshown(ports, referenced(shown.content));
  const heading = useRef<HTMLHeadingElement>(null);
  // A question that opens by itself takes no focus from what the user writes.
  const asked = useRef(props.focus);
  useEffect(() => {
    if (asked.current) heading.current?.focus({ preventScroll: true });
  }, []);
  const open = (id: string) =>
    all.some((other) => other.id === id) ? () => choose(id) : undefined;
  const brought = unseen.revealed && !unseen.hidden;
  const acting = { ...props, ...version, send, busy, panel, setPanel, unshown, brought, laid };
  const head = (
    <CardMenu groups={menu(acting, feedback)}>
      <Head decision={shown} series={inSeries(all, decision)} now={now} heading={heading} />
    </CardMenu>
  );
  const reason = <Reason decision={shown} now={now} />;
  const basis = hasBasis(shown) ? (
    <Basis ports={ports} decision={shown} inCall={inCall} open={open} />
  ) : null;
  const keys = <Keys {...acting} />;
  const long = questionSize(shown.content.question) === 'long';
  return <CardLayout label="Question" {...{ narrow, head, reason, basis, keys, long }} />;
}
