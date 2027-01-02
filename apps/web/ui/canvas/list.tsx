import type { Decision } from '@ovh/core/contracts';
import type { ReactNode } from 'react';
import { cn } from '../cn';
import { needsAnswer, overdue, senderName, stamp, standing } from './model';
import type { Lists, Row } from './model';

/** The one line under a title: who asks, about what, and what is pressing or already done. */
function meta({ members }: Row, now: number): { text: string; late: boolean } {
  const first = members.find((decision) => needsAnswer(decision, now)) ?? members[0]!;
  const late = members.some((decision) => overdue(decision, now));
  const parts = [senderName(first), first.content.topic];
  if (members.length > 1) parts.push(`${members.length} questions`);
  const due = first.content.deadline;
  if (late) parts.unshift('Overdue');
  else if (due && needsAnswer(first, now)) parts.unshift(`Due ${stamp(due)}`);
  parts.push(standing(first, now));
  if (first.number) parts.unshift(`No. ${first.number}`);
  return { text: parts.filter(Boolean).join(' · '), late };
}

interface Picking {
  choose: (decision: Decision) => void;
  now: number;
}

function Rows({ rows, choose, now }: Picking & { rows: Row[] }) {
  return (
    <ul>
      {rows.map((row) => {
        const line = meta(row, now);
        return (
          <li key={row.key} className="border-b border-line">
            <button
              type="button"
              className="flex min-h-[60px] w-full cursor-pointer flex-col justify-center px-4 py-2 text-left hover:bg-soft"
              onClick={() => choose(row.members[0]!)}
            >
              <span className="line-clamp-2 text-base break-words">{row.title}</span>
              <span className={cn('truncate text-sm', line.late ? 'text-bad' : 'text-muted')}>
                {line.text}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A group that is out of the way until it is asked for. */
function Folded({ title, rows, ...pick }: Picking & { title: string; rows: Row[] }) {
  if (!rows.length) return null;
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold text-muted">
        {title} ({rows.length})
      </summary>
      <Rows rows={rows} {...pick} />
    </details>
  );
}

export interface ListProps extends Picking {
  lists: Lists;
}

export function DecisionList({ lists, ...pick }: ListProps): ReactNode {
  return (
    <nav aria-label="Questions">
      <h2 className="px-4 py-2 text-sm font-semibold text-muted">To decide</h2>
      {lists.toDecide.length ? (
        <Rows rows={lists.toDecide} {...pick} />
      ) : (
        <p className="px-4 py-2 text-base">Nothing to decide.</p>
      )}
      <Folded title="Asked back" rows={lists.asked} {...pick} />
      <Folded title="Later" rows={lists.later} {...pick} />
      <Folded title="Sent" rows={lists.sent} {...pick} />
    </nav>
  );
}
