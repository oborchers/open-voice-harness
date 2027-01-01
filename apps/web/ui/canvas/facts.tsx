import type { ReactNode } from 'react';
import type { DecisionDetail } from '@ovh/core/contracts';

export function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3">
      <dt className="break-words text-muted">{name}</dt>
      <dd className="min-w-0 break-words whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

/** Facts of the sender as label and value, in the sender's order. */
export function Details({ details }: { details: readonly DecisionDetail[] }) {
  return details.map(({ label, value }, at) => (
    <Line key={`${at} ${label}`} name={label}>
      {value}
    </Line>
  ));
}
