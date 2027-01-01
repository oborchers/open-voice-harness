import type { Decision, DecisionOption, DecisionState } from '@ovh/core/contracts';

/** `passed_on`: a sender has read the current answer, so it cannot be cancelled any more. */
export type Shown = Decision & { passed_on?: boolean };

/** One row of the list: a single decision, or all decisions of one series and edition. */
export interface Row {
  key: string;
  title: string;
  /** Oldest first, a series in the order of its positions. */
  members: Shown[];
}

export interface Lists {
  toDecide: Row[];
  later: Row[];
  /** Answered and not yet carried out. */
  sent: Row[];
}

const waiting: ReadonlySet<DecisionState> = new Set(['open', 'clarifying']);
const sent: ReadonlySet<DecisionState> = new Set(['submitted', 'answered', 'failed']);

function putOff(decision: Shown, now: number): boolean {
  if (decision.state !== 'open' || decision.answer?.kind !== 'later') return false;
  const until = decision.snoozed_until;
  return until === undefined || Date.parse(until) > now;
}

export function needsAnswer(decision: Shown, now: number): boolean {
  return waiting.has(decision.state) && !putOff(decision, now);
}

export function overdue(decision: Shown, now: number): boolean {
  const { deadline } = decision.content;
  return !!deadline && waiting.has(decision.state) && Date.parse(deadline) < now;
}

const seriesKey = ({ content }: Shown) =>
  content.series ? `series:${content.series.key}/${content.series.edition}` : undefined;

const senderName = ({ content, principal }: Shown) => content.sender ?? principal;
export { senderName };

const age = (a: Shown, b: Shown) =>
  a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
const place = (a: Shown, b: Shown) =>
  (a.content.series?.position ?? Infinity) - (b.content.series?.position ?? Infinity) || age(a, b);

function rows(decisions: Shown[]): Row[] {
  const byKey = new Map<string, Shown[]>();
  for (const decision of [...decisions].sort(age)) {
    const key = seriesKey(decision) ?? decision.id;
    byKey.set(key, [...(byKey.get(key) ?? []), decision]);
  }
  const list = [...byKey].map(([key, members]) => {
    members.sort(place);
    const first = members[0]!;
    return { key, title: first.content.series?.title ?? first.content.question, members };
  });
  // Rows of one sender and topic stand together, where the oldest of them is.
  const group = ({ members }: Row) =>
    JSON.stringify([senderName(members[0]!), members[0]!.content.topic ?? '']);
  const order = [...new Set(list.map(group))];
  return list.sort((a, b) => order.indexOf(group(a)) - order.indexOf(group(b)));
}

export function lists(decisions: Shown[], now: number): Lists {
  return {
    toDecide: rows(decisions.filter((decision) => needsAnswer(decision, now))),
    later: rows(decisions.filter((decision) => putOff(decision, now))),
    sent: rows(decisions.filter((decision) => sent.has(decision.state))),
  };
}

/** The order in which the open decisions are walked through. */
export function walk(value: Lists): string[] {
  return value.toDecide.flatMap((row) => row.members.map(({ id }) => id));
}

/** The decision after this one, or before it at the end of the walk. */
export function following(order: string[], id: string): string | undefined {
  const at = order.indexOf(id);
  return order[at + 1] ?? order[at - 1];
}

export function neighbours(order: string[], id: string) {
  const at = order.indexOf(id);
  if (at < 0) return { previous: undefined, next: order[0] };
  return { previous: order[at - 1], next: order[at + 1] };
}

/** Where a decision stands in its series, counted over all members that are listed. */
export function inSeries(decisions: Shown[], decision: Shown) {
  const key = seriesKey(decision);
  if (!key) return undefined;
  const members = decisions.filter((other) => seriesKey(other) === key).sort(place);
  const at = members.findIndex(({ id }) => id === decision.id);
  if (at < 0) return undefined;
  return { title: decision.content.series!.title, at: at + 1, of: members.length };
}

const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
export { stamp };

const chosen = (decision: Shown) => {
  const { option_ids = [] } = decision.answer ?? {};
  return option_ids
    .map((id) => {
      const option = decision.content.options?.find((candidate) => candidate.id === id);
      return option ? `${id} ${option.label}` : id;
    })
    .join(', ');
};

/** What the user answered, in one line. */
export function answerWords(decision: Shown): string | undefined {
  const { answer } = decision;
  if (!answer) return undefined;
  const values = Object.entries(answer.values ?? {}).map(([id, value]) => {
    const field = decision.content.fields?.find((candidate) => candidate.id === id);
    return `${field?.label ?? id}: ${value}`;
  });
  return [chosen(decision), ...values, answer.text].filter(Boolean).join(', ') || 'Done';
}

const closed = (decision: Shown) => {
  if (decision.closed_reason === 'answered_elsewhere')
    return `Answered in chat, according to ${senderName(decision)}`;
  if (decision.closed_reason === 'superseded') return 'Replaced by a newer question';
  return `Withdrawn by ${senderName(decision)}`;
};

const states: Record<DecisionState, (decision: Shown) => string | undefined> = {
  open: () => undefined,
  clarifying: () => 'You asked back. Waiting for a reply.',
  submitted: () => 'Sent, waiting for confirmation',
  answered: () => 'Answered',
  done: () => 'Done',
  failed: () => 'Failed',
  closed,
};

/** The times that "Later" offers, seen from now and in the time of the device. */
export function laterTimes(now: number) {
  const atNine = (days: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(9, 0, 0, 0);
    return date.toISOString();
  };
  const untilMonday = (8 - new Date(now).getDay()) % 7 || 7;
  return [
    { label: 'In 1 hour', until: new Date(now + 3_600_000).toISOString() },
    { label: 'Tomorrow 9:00', until: atNine(1) },
    { label: 'Monday 9:00', until: atNine(untilMonday) },
  ];
}

export interface Reference {
  id: string;
  /** The options that point to it, such as "A Grey". */
  option?: string;
}

const artifactIds = /\bart_[0-9A-HJKMNP-TV-Z]{26}\b/g;

/** Everything a question points to: its references, its options and what an approved text names. */
export function referenced({ refs = [], approval, ...content }: Shown['content']): Reference[] {
  const options: readonly DecisionOption[] = content.options ?? [];
  const named: readonly string[] = approval?.text.match(artifactIds) ?? [];
  const ids = [...options.flatMap(({ ref }) => (ref ? [ref] : [])), ...refs, ...named];
  return [...new Set(ids)].map((id) => {
    const option = options
      .filter(({ ref }) => ref === id)
      .map((one) => `${one.id} ${one.label}`)
      .join(', ');
    return { id, ...(option ? { option } : {}) };
  });
}

/** The one line that says where a decision stands. A new open question has none. */
export function standing(decision: Shown, now: number): string | undefined {
  if (!putOff(decision, now)) return states[decision.state](decision);
  const until = decision.snoozed_until;
  return until ? `Put off until ${stamp(until)}` : 'Put off';
}
