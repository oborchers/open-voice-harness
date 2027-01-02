import type { Decision, DecisionOption, DecisionState } from '@ovh/core/contracts';

/** One row of the list: a single decision, or all decisions of one series and edition. */
export interface Row {
  key: string;
  title: string;
  /** Oldest first, a series in the order of its positions. */
  members: Decision[];
}

export interface Lists {
  toDecide: Row[];
  /** The user asked back and waits for the reply of the sender. */
  asked: Row[];
  later: Row[];
  /** Answered and not yet carried out. */
  sent: Row[];
}

const unanswered: ReadonlySet<DecisionState> = new Set(['open', 'clarifying']);
const sent: ReadonlySet<DecisionState> = new Set(['submitted', 'answered', 'failed']);

function putOff(decision: Decision, now: number): boolean {
  if (decision.state !== 'open' || decision.answer?.kind !== 'later') return false;
  const until = decision.snoozed_until;
  return until === undefined || Date.parse(until) > now;
}

/** Whether it is the user's turn. A question that they asked back waits for its sender. */
export function needsAnswer(decision: Decision, now: number): boolean {
  return decision.state === 'open' && !putOff(decision, now);
}

export function overdue(decision: Decision, now: number): boolean {
  const { deadline } = decision.content;
  return !!deadline && unanswered.has(decision.state) && Date.parse(deadline) < now;
}

const seriesKey = ({ content }: Decision) =>
  content.series ? `series:${content.series.key}/${content.series.edition}` : undefined;

const senderName = ({ content, principal }: Decision) => content.sender ?? principal;
export { senderName };

const age = (a: Decision, b: Decision) =>
  a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
const place = (a: Decision, b: Decision) =>
  (a.content.series?.position ?? Infinity) - (b.content.series?.position ?? Infinity) || age(a, b);

const due = ({ content }: Decision) =>
  content.deadline ? Date.parse(content.deadline) : Number.MAX_SAFE_INTEGER;

function rows(decisions: Decision[]): Row[] {
  const byKey = new Map<string, Decision[]>();
  for (const decision of [...decisions].sort(age)) {
    const key = seriesKey(decision) ?? decision.id;
    byKey.set(key, [...(byKey.get(key) ?? []), decision]);
  }
  // Fixed order: the nearest deadline first, then what came first. A series is one row.
  const list = [...byKey].map(([key, members]) => {
    const deadline = Math.min(...members.map(due));
    const arrival = members[0]!;
    members.sort(place);
    const first = members[0]!;
    const title = first.content.series?.title ?? first.content.question;
    return { key, title, members, deadline, arrival };
  });
  list.sort((a, b) => a.deadline - b.deadline || age(a.arrival, b.arrival));
  return list.map(({ key, title, members }) => ({ key, title, members }));
}

export function lists(decisions: Decision[], now: number): Lists {
  return {
    toDecide: rows(decisions.filter((decision) => needsAnswer(decision, now))),
    asked: rows(decisions.filter((decision) => decision.state === 'clarifying')),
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
export function inSeries(decisions: Decision[], decision: Decision) {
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

/** The letter that stands before an option on screen. The sender's own ID is not for reading. */
export const letter = (at: number): string =>
  at < 26 ? String.fromCharCode(65 + at) : String(at + 1);

/** An option as the card names it, such as "B White". */
function named(content: Decision['content'], id: string): string {
  const options: readonly DecisionOption[] = content.options ?? [];
  const at = options.findIndex((option) => option.id === id);
  return at < 0 ? id : `${letter(at)} ${options[at]!.label}`;
}

/** What the user answered, in one line. */
export function answerWords(decision: Decision): string | undefined {
  const { answer } = decision;
  if (!answer) return undefined;
  const values = Object.entries(answer.values ?? {}).map(([id, value]) => {
    const field = decision.content.fields?.find((candidate) => candidate.id === id);
    return `${field?.label ?? id}: ${value}`;
  });
  const chosen = (answer.option_ids ?? []).map((id) => named(decision.content, id)).join(', ');
  return [chosen, ...values, answer.text].filter(Boolean).join(', ') || 'Done';
}

const closed = (decision: Decision) => {
  if (decision.closed_reason === 'answered_elsewhere')
    return `Answered in chat, according to ${senderName(decision)}`;
  if (decision.closed_reason === 'superseded') return 'Replaced by a newer question';
  return `Withdrawn by ${senderName(decision)}`;
};

const states: Record<DecisionState, (decision: Decision) => string | undefined> = {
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
export function referenced({ refs = [], approval, ...content }: Decision['content']): Reference[] {
  const options: readonly DecisionOption[] = content.options ?? [];
  const named: readonly string[] = approval?.text.match(artifactIds) ?? [];
  const ids = [...options.flatMap(({ ref }) => (ref ? [ref] : [])), ...refs, ...named];
  return [...new Set(ids)].map((id) => {
    const option = options
      .flatMap(({ ref, label }, at) => (ref === id ? [`${letter(at)} ${label}`] : []))
      .join(', ');
    return { id, ...(option ? { option } : {}) };
  });
}

/**
 * The option that the sender recommends. It is never read from the wording, and an approval has
 * none: OVH does not lean to a side of something that cannot be taken back.
 */
export function recommendedOption({ form, recommended }: Decision['content']): string | undefined {
  return form === 'approval' ? undefined : recommended;
}

/** A question of this length is read in two parts: what is asked first, then the rest. */
const long = 160;

export function questionSize({ length }: string): 'short' | 'medium' | 'long' {
  if (length <= 90) return 'short';
  return length <= 180 ? 'medium' : 'long';
}

/** The first sentence of a long question and what follows it. Nothing is left out. */
export function questionParts(question: string): { lead: string; rest: string } {
  const end =
    question.length > long ? /(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"“„(])|\n+/u.exec(question) : null;
  if (!end) return { lead: question, rest: '' };
  return { lead: question.slice(0, end.index), rest: question.slice(end.index + end[0].length) };
}

/** Whether the user can still take their last answer back. */
export function undoable({ state, answer, passed_on }: Decision): boolean {
  if (!answer || passed_on) return false;
  return state === 'open' ? answer.kind === 'later' : unanswered.has(state) || sent.has(state);
}

/** The one line that says where a decision stands. A new open question has none. */
export function standing(decision: Decision, now: number): string | undefined {
  if (!putOff(decision, now)) return states[decision.state](decision);
  const until = decision.snoozed_until;
  return until ? `Put off until ${stamp(until)}` : 'Put off';
}
