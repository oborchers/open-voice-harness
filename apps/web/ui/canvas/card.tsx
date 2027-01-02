import { basisParts, type Decision, type DecisionDetail } from '@ovh/core/contracts';
import type { Ref } from 'react';
import type { Ports } from '../hooks';
import { cn } from '../cn';
import { Markdown } from '../markdown';
import { Approval } from './approval';
import { Details, facts } from './facts';
import { Piece, useLay } from './parts';
import { Refs } from './refs';
import {
  answerWords,
  overdue,
  questionParts,
  questionSize,
  recommendedOption,
  referenced,
  senderName,
  stamp,
  standing,
} from './model';

type Series = { title: string; at: number; of: number } | undefined;

/** Who asks, about what, and until when. */
function Facts({ decision, series, now }: { decision: Decision; series: Series; now: number }) {
  const { topic, deadline } = decision.content;
  const late = overdue(decision, now);
  // On the workbench the head of the window names the number and the topic.
  const headed = !!useLay();
  return (
    <p className="flex flex-wrap gap-x-2 text-sm text-muted">
      {series && (
        <span>
          {series.title} · {series.at} of {series.of}
        </span>
      )}
      {!headed && decision.number && <span>No. {decision.number}</span>}
      <span>{senderName(decision)}</span>
      {!headed && topic && <span>{topic}</span>}
      {deadline && (
        <span className={late ? 'font-semibold text-bad' : undefined}>
          {late ? 'Overdue since' : 'Due'} {stamp(deadline)}
        </span>
      )}
    </p>
  );
}

/** Where the question stands and what the user answered. */
function Standing({ decision, now }: { decision: Decision; now: number }) {
  const state = standing(decision, now);
  const words = decision.answer?.kind === 'later' ? undefined : answerWords(decision);
  if (!state && !words) return null;
  return (
    <div role="status" className="rounded-2xl bg-soft px-3 py-2 text-sm">
      {state && <p className="font-medium">{state}</p>}
      {words && (
        <p className="break-words">
          {decision.answer?.kind === 'question' ? 'You asked' : 'Your answer'}: {words}
        </p>
      )}
    </div>
  );
}

/** The longer a question is, the smaller it is set. */
const sizes = {
  short: 'text-lg md:text-2xl',
  medium: 'text-lg md:text-xl',
  long: 'text-base md:text-lg',
};

/** Who asks and what: the head of the card. */
export function Head({
  decision,
  series,
  now,
  heading,
}: {
  decision: Decision;
  series: Series;
  now: number;
  heading: Ref<HTMLHeadingElement>;
}) {
  const { lead, rest } = questionParts(decision.content.question);
  return (
    <div className="flex flex-col gap-2">
      <Facts decision={decision} series={series} now={now} />
      <h2
        ref={heading}
        // A Tab stop, so the keyboard reaches the menu of the card.
        tabIndex={0}
        className={cn(
          'rounded-md font-semibold break-words',
          sizes[questionSize(decision.content.question)],
        )}
      >
        {lead}
      </h2>
      {rest && <p className="text-base break-words whitespace-pre-wrap">{rest}</p>}
    </div>
  );
}

/** Whether the sender gave anything to look at beside the question. */
export const hasBasis = (decision: Decision): boolean => basisParts(decision).length > 0;

function FactList({ details }: { details: readonly DecisionDetail[] }) {
  if (!details.length) return null;
  return (
    <dl aria-label="Facts" className={cn(facts, 'text-base')}>
      <Details details={details} />
    </dl>
  );
}

/** Why the sender asks and what they would do. */
export function Reason({ decision, now }: { decision: Decision; now: number }) {
  const { recommendation, context, details = [], options = [] } = decision.content;
  const main = recommendedOption(decision.content);
  // A filled button already says which one is recommended.
  const marked = options.some(({ id }) => id === main);
  return (
    <>
      {recommendation && (
        <p className="text-base break-words text-muted">
          {!marked && <span className="font-semibold">Recommended: </span>}
          {recommendation}
        </p>
      )}
      {!hasBasis(decision) && (
        <>
          <FactList details={details} />
          {context && <Markdown text={context} />}
        </>
      )}
      <Standing decision={decision} now={now} />
    </>
  );
}

/** What the sender wants the user to look at before answering. OVH adds nothing to it. */
export function Basis({
  ports,
  decision,
  inCall,
  open,
}: {
  ports: Ports;
  decision: Decision;
  inCall: boolean;
  open: (id: string) => (() => void) | undefined;
}) {
  const { report } = decision;
  const { context, details = [], approval } = decision.content;
  // On the workbench the parts are windows on the surface, so nothing lies between.
  const on = !!useLay();
  return (
    <div className={on ? 'contents' : 'flex min-w-0 flex-col gap-4'}>
      {report && (
        <Piece id="reply" name="Reply">
          <p className="rounded-2xl bg-soft px-3 py-2 text-base break-words whitespace-pre-wrap">
            {senderName(decision)} wrote: {report}
          </p>
        </Piece>
      )}
      {!!details.length && (
        <Piece id="facts" name="Facts">
          <FactList details={details} />
        </Piece>
      )}
      {context && (
        <Piece id="context" name="Context">
          <Markdown text={context} />
        </Piece>
      )}
      {approval && (
        <Piece id="approval" name="Approval">
          <Approval approval={approval} />
        </Piece>
      )}
      {/* Side by side; a part that needs more room than its share has a row of its own. */}
      <div
        className={
          on
            ? 'contents'
            : 'flex flex-wrap items-start gap-3 empty:hidden [&>*]:max-w-full [&>*]:flex-[1_1_18rem]'
        }
      >
        <Refs refs={referenced(decision.content)} {...{ ports, inCall, open }} />
      </div>
    </div>
  );
}
