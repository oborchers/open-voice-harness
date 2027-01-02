import type { ReactNode } from 'react';
import type { DecisionDetail } from '@ovh/core/contracts';

/** One list of facts: the names share a column that is as wide as the longest of them. */
export const facts = 'grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-4 gap-y-1.5';

export function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="break-words text-muted">{name}</dt>
      <dd className="min-w-0 break-words whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

/** A value that is nothing but an ISO date reads as the user writes dates. */
export function written(value: string): string {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? [];
  if (!year) return value;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  // A day that the month does not have stays as the sender wrote it.
  if (date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day)) return value;
  return date.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

/** Facts of the sender as label and value, in the sender's order. */
export function Details({ details }: { details: readonly DecisionDetail[] }) {
  return details.map(({ label, value }, at) => (
    <Line key={`${at} ${label}`} name={label}>
      {written(value)}
    </Line>
  ));
}
