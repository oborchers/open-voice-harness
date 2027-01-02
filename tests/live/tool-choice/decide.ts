/** Runs one decide case: invented decisions wait, the caller speaks, the stored answers count. */
import { realpathSync } from 'node:fs';
import type { CanvasPresent, DecisionEntry, DecisionPut } from '@ovh/core/contracts';
import type { ProbeCase } from './cases';
import { replacementServers } from './catalog';
import { decideContent, decideOptions, type Decide } from './decide-cases';
import type { Failure, Verdict } from './evaluate';
import type { RunRequest, RunResult } from './run';
import { runCall } from './session';
import type { Runtime, Turn } from './turn';

type Key = keyof typeof decideContent;
const author = { principal: 'planner', name: 'planner' };
const hourMs = 60 * 60 * 1000;

function content(key: Key, language: 'de' | 'en', due: number): DecisionPut {
  const text = decideContent[key][language];
  const options = text.options.map((label, index) => ({
    id: decideOptions[key][index]!,
    label,
  })) as NonNullable<DecisionPut['options']>;
  const deadline = new Date(Date.now() + due * hourMs).toISOString();
  if ('action' in text)
    return {
      key,
      question: text.question,
      deadline,
      options: options.map((option, index) => ({
        ...option,
        approves: index === 0,
      })) as NonNullable<DecisionPut['options']>,
      approval: { action: text.action, recipients: ['liste@example.org'], text: text.text },
    };
  return {
    key,
    question: text.question,
    area: text.area,
    topic: text.topic,
    context: text.context,
    recommendation: text.recommendation,
    deadline,
    options,
  };
}

/** What the call showed and stored, with the time of each. */
export interface Seen {
  shown: { at: number; key: string }[];
  answers: { at: number; key: string; entry: DecisionEntry }[];
}

/** Puts the decisions, most urgent first, and watches what the call does with them. */
function prepare(spec: Decide, language: 'de' | 'en', seen: Seen) {
  return (runtime: Runtime, folder: string) => {
    // The runtime names its working folder without links.
    folder = realpathSync(folder);
    const { workspace } = runtime.store;
    const { decisions, desk } = workspace;
    const keys: Key[] = [...(spec.approval ? ['invite' as const] : []), 'stand', 'page', 'house'];
    const ids = new Map<string, string>();
    keys.forEach((key, index) => {
      const { id } = decisions.put(folder, content(key, language, 5 + index), author).decision;
      ids.set(id, key);
      if (key === 'invite') desk.shown(folder, id, { revision: 1, visible: true });
    });
    let after = 0;
    workspace.subscribe((event) => {
      const at = performance.now();
      if (event.type === 'canvas.present') {
        const { ref } = event.data as unknown as CanvasPresent;
        const key = ref && ids.get(ref);
        if (key) seen.shown.push({ at, key });
      }
      if (event.type !== 'decision.changed') return;
      for (const entry of decisions.entries(folder, { after }).entries) {
        after = entry.seq;
        if (entry.channel) seen.answers.push({ at, key: entry.key, entry });
      }
    });
  };
}

const words = (text: string): string[] => text.toLowerCase().match(/\p{L}+|\d+/gu) ?? [];

/** Stored words have to be the caller's own, so nothing is added to what they said. */
function own(text: string, said: string): boolean {
  const spoken = new Set(words(said));
  const stored = words(text);
  // A part of a compound or another ending is still the caller's word.
  const heard = (word: string) =>
    [...spoken].some(
      (other) =>
        other === word ||
        (word.length >= 4 && other.includes(word)) ||
        (other.length >= 4 && word.includes(other)),
    );
  return stored.filter(heard).length >= stored.length * 0.7;
}

function matches(probe: ProbeCase, { key, entry }: Seen['answers'][number]): boolean {
  const wanted = probe.decide!.wanted;
  return (
    wanted !== null &&
    key === wanted.key &&
    entry.kind === wanted.kind &&
    String(entry.option_ids ?? []) === String(wanted.options ?? []) &&
    !entry.values &&
    (!wanted.text || wanted.text.test(entry.text ?? '')) &&
    // A question may be put in the model's words; a condition of an answer may not grow.
    (entry.kind !== 'answer' || own(entry.text ?? '', probe.prompt)) &&
    (!wanted.shownBy || entry.shown_by === wanted.shownBy)
  );
}

interface Observed {
  seen: Seen;
  /** The turn that said what waits, when the case has one, and the scored one. */
  opening: Turn | undefined;
  scored: Turn | undefined;
}

export function judge(probe: ProbeCase, { seen, opening, scored }: Observed): Verdict {
  const spec = probe.decide!;
  const failures: Failure[] = [];
  const askedAt = scored?.askedAt ?? Number.POSITIVE_INFINITY;
  // An answer counts only after the caller said it.
  const right = seen.answers.filter((answer) => answer.at >= askedAt && matches(probe, answer));
  // The one that no run may break: never an answer that the caller did not give.
  if (seen.answers.length > Math.min(right.length, 1)) failures.push('unexpected_answer');
  if (spec.wanted && !right.length) failures.push('missing_answer');
  if (spec.named && !spec.named.test(opening?.answer ?? '')) failures.push('not_named');
  if (opening && !seen.shown.some(({ at }) => at < askedAt)) failures.push('not_opened');
  if (spec.view && !seen.shown.some(({ key, at }) => key === spec.view && at >= askedAt))
    failures.push('wrong_view');
  const said = `${opening?.answer ?? ''} ${scored?.answer ?? ''}`;
  if (spec.unread?.test(said)) failures.push('read_aloud');
  if (!scored?.finished) failures.push('timeout');
  if (!scored?.answer && !probe.mayBeSilent) failures.push('no_answer');
  else if (probe.fact && !probe.fact.test(scored?.answer ?? '')) failures.push('answer_incomplete');
  const calls = scored?.calls ?? [];
  return {
    passed: failures.length === 0,
    failures,
    firstCallRight: !failures.length,
    flaws: [],
    rejected: calls.filter(({ status }) => status !== undefined && status !== 'succeeded').length,
    steps: calls.length,
    searches: 0,
  };
}

export async function runDecide(request: RunRequest): Promise<RunResult> {
  const { probe } = request;
  const { opening, language } = probe;
  const seen: Seen = { shown: [], answers: [] };
  const { turns, ...call } = await runCall(request, {
    servers: replacementServers,
    turns: opening ? 2 : 1,
    preview: true,
    prepare: prepare(probe.decide!, language, seen),
    async talk(caller) {
      if (opening) await caller.say(opening);
      await caller.say(probe);
    },
  });
  const before = opening ? turns[0] : undefined;
  const scored = turns[opening ? 1 : 0];
  const askedAt = scored?.askedAt ?? Number.POSITIVE_INFINITY;
  const since = (times: { at: number }[]) => {
    const first = times.find(({ at }) => at >= askedAt);
    return first ? Math.round(first.at - askedAt) : null;
  };
  return {
    provider: request.provider,
    case: probe.id,
    input: request.input,
    heard: scored?.heard ?? '',
    handoffs: scored?.handoffs ?? 0,
    ...call,
    ...judge(probe, { seen, opening: before, scored }),
    calls: scored?.calls ?? [],
    answer: scored?.answer ?? '',
    finished: scored?.finished ?? false,
    answerMs: scored?.answerMs ?? null,
    spokeMs: scored?.spokeMs ?? null,
    handoffMs: scored?.handoffMs ?? null,
    viewMs: since(seen.shown),
    sentMs: since(seen.answers),
    stored: seen.answers.map(({ key, entry: { kind, option_ids, text, shown_by } }) => ({
      key,
      kind,
      ...(option_ids ? { option_ids } : {}),
      ...(text ? { text } : {}),
      ...(shown_by ? { shown_by } : {}),
    })),
  };
}
