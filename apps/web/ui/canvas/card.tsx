import type { Decision } from '@ovh/core/contracts';
import type { Ref } from 'react';
import type { Ports } from '../hooks';
import { Markdown } from '../markdown';
import { Approval } from './approval';
import { Refs } from './refs';
import { answerWords, overdue, referenced, senderName, stamp, standing } from './model';

type Series = { title: string; at: number; of: number } | undefined;

/** Who asks, about what, and until when. */
function Facts({ decision, series, now }: { decision: Decision; series: Series; now: number }) {
  const { topic, deadline } = decision.content;
  const late = overdue(decision, now);
  return (
    <p className="flex flex-wrap gap-x-2 text-sm text-muted">
      {series && (
        <span>
          {series.title} · {series.at} of {series.of}
        </span>
      )}
      <span>{senderName(decision)}</span>
      {topic && <span>{topic}</span>}
      {deadline && (
        <span className={late ? 'font-semibold text-bad' : undefined}>
          {late ? 'Overdue since' : 'Due'} {stamp(deadline)}
        </span>
      )}
    </p>
  );
}

/** Where the question stands and what came back from its sender. */
function Standing({ decision, now }: { decision: Decision; now: number }) {
  const state = standing(decision, now);
  const words = answerWords(decision);
  const { report } = decision;
  if (!state && !report) return null;
  return (
    <div role="status" className="rounded-2xl bg-soft px-3 py-2 text-sm">
      {state && <p className="font-medium">{state}</p>}
      {words && decision.answer?.kind !== 'later' && (
        <p className="break-words">
          {decision.answer?.kind === 'question' ? 'You asked' : 'Your answer'}: {words}
        </p>
      )}
      {report && (
        <p className="break-words whitespace-pre-wrap">
          {senderName(decision)} wrote: {report}
        </p>
      )}
    </div>
  );
}

/** The question with everything that belongs to it. The keys that answer it sit below. */
export function Card({
  ports,
  decision,
  series,
  now,
  inCall,
  drawn,
  heading,
  open,
}: {
  ports: Ports;
  decision: Decision;
  series: Series;
  now: number;
  inCall: boolean;
  drawn: (id: string) => void;
  heading: Ref<HTMLHeadingElement>;
  open: (id: string) => (() => void) | undefined;
}) {
  const { question, context, recommendation, approval } = decision.content;
  return (
    <div className="flex flex-col gap-3">
      <Facts decision={decision} series={series} now={now} />
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold break-words outline-none">
        {question}
      </h2>
      <Standing decision={decision} now={now} />
      {context && <Markdown text={context} />}
      {approval && <Approval approval={approval} />}
      <Refs refs={referenced(decision.content)} {...{ ports, inCall, drawn, open }} />
      {recommendation && (
        <p className="text-base break-words">
          <span className="font-semibold">Recommended:</span> {recommendation}
        </p>
      )}
    </div>
  );
}
