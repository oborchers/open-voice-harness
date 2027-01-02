/**
 * The order of the cards, the same for the screen and for the voice: the nearest deadline first,
 * then what came first. A series stays together, in the order of its positions.
 */
import type { Decision } from './generated';

/** Put off by the user: for a time that has not come, or without one. */
export function putOff(decision: Decision, now: number): boolean {
  if (decision.state !== 'open' || decision.answer?.kind !== 'later') return false;
  const until = decision.snoozed_until;
  return until === undefined || Date.parse(until) > now;
}

/** Whether it is the user's turn. A question that they asked back waits for its sender. */
export function needsAnswer(decision: Decision, now: number): boolean {
  return decision.state === 'open' && !putOff(decision, now);
}

export const seriesKey = ({ content }: Decision): string | undefined =>
  content.series ? `series:${content.series.key}/${content.series.edition}` : undefined;

const age = (a: Decision, b: Decision): number =>
  a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

/** Within a series: by position, then by age. */
export const byPlace = (a: Decision, b: Decision): number =>
  (a.content.series?.position ?? Infinity) - (b.content.series?.position ?? Infinity) || age(a, b);

const due = ({ content }: Decision): number =>
  content.deadline ? Date.parse(content.deadline) : Number.MAX_SAFE_INTEGER;

export interface StackRow {
  /** The series key, or the decision's ID. */
  key: string;
  members: Decision[];
}

/** One row for each single decision and each series, in the order of the cards. */
export function stackRows(decisions: readonly Decision[]): StackRow[] {
  const byKey = new Map<string, Decision[]>();
  for (const decision of [...decisions].sort(age)) {
    const key = seriesKey(decision) ?? decision.id;
    byKey.set(key, [...(byKey.get(key) ?? []), decision]);
  }
  return [...byKey]
    .map(([key, members]) => {
      const deadline = Math.min(...members.map(due));
      const arrival = members[0]!;
      return { key, members: members.sort(byPlace), deadline, arrival };
    })
    .sort((a, b) => a.deadline - b.deadline || age(a.arrival, b.arrival))
    .map(({ key, members }) => ({ key, members }));
}
