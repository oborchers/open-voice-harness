/**
 * Whether a disturbed answer went on as it should. It reads what the caller could hear, transcribed
 * again, and what the page and the server reported, so a run can be judged without a call.
 */
import { sum, type Utterance } from './cases';
import { monthsIn } from './months';
import type { ProviderId } from './providers';

/** Something the call reported, on the wall clock of the recording. */
export interface Mark {
  at: number;
  what: 'call' | 'ready' | 'playing' | 'quiet' | 'clear' | 'interrupted' | 'continuation';
}

export const disturbanceLimits = {
  /** The longest the old answer may go on once the caller has begun to speak over it. */
  stopMs: 5000,
  /** The months that may still come before the new answer: those said while the caller speaks. */
  monthsBeforeAnswer: 2,
  /** The longest a call may take to have a provider again once the network is back. */
  returnMs: 20000,
};

export interface Verdict {
  /** Null: the run never got to the disturbance or could not be read, so it checked nothing. */
  hit: boolean | null;
  failures: string[];
}

interface Run {
  provider: ProviderId;
  language: Utterance['language'];
  /** The answer had reached the month at which the disturbance comes. */
  reached: boolean;
  /** The page played sound when the disturbance came. */
  playing: boolean;
  marks: Mark[];
  /**
   * What was heard before the disturbance came and from then on. Null without a transcription.
   */
  before: string | null;
  after: string | null;
}

const unchecked = (why: string): Verdict => ({ hit: null, failures: [why] });
const verdict = (failures: string[]): Verdict => ({
  hit: failures.length === 0,
  failures: [...new Set(failures)],
});
const december = 11;

export interface Interrupted extends Run {
  /** When the caller began to speak over the answer. */
  startedAt: number;
}

/**
 * How long the old answer went on: until Google said that it was interrupted, or until the page of
 * GPT-Live, which reports no such thing, went quiet. Null: it did not stop.
 */
export function stoppedMs({ provider, marks, startedAt }: Interrupted): number | null {
  const ends = provider === 'gemini-live' ? ['interrupted'] : ['quiet', 'clear'];
  const stop = marks.find(({ at, what }) => at >= startedAt && ends.includes(what));
  return stop ? stop.at - startedAt : null;
}

/**
 * What the caller hears from the first word of their own on: the end of the old answer while they
 * speak, then the new answer and no month any more.
 */
function newAnswer(after: string, language: Utterance['language']): string[] {
  const at = after.search(sum);
  const old = monthsIn(at < 0 ? after : after.slice(0, at), language);
  return [
    ...(at < 0 ? ['no_new_answer'] : []),
    ...(old.length > disturbanceLimits.monthsBeforeAnswer ? ['went_on'] : []),
    ...(at >= 0 && monthsIn(after.slice(at), language).length ? ['month_after_answer'] : []),
  ];
}

export function judgeInterrupt(run: Interrupted): Verdict {
  const { reached, playing, marks, before, after, language, startedAt } = run;
  if (!reached) return unchecked('not_reached');
  if (before === null || after === null) return unchecked('not_transcribed');
  const stopped = stoppedMs(run);
  return verdict([
    ...(playing && monthsIn(before, language).length ? [] : ['not_playing_before']),
    ...(stopped !== null && stopped <= disturbanceLimits.stopMs ? [] : ['went_on']),
    ...newAnswer(after, language),
    ...(monthsIn(`${before} ${after}`, language).includes(december) ? ['counted_to_the_end'] : []),
    ...(marks.some(({ at, what }) => what === 'ready' && at >= startedAt) ? ['new_session'] : []),
  ]);
}

export interface Reconnected extends Run {
  droppedAt: number;
  /** When the network was back. */
  returnedAt: number;
  /** What was heard of the answer to the question after the continuation. Empty without sound. */
  answer: string | null;
  /**
   * The model's transcript of that answer. It tells the content, because a single spoken number is
   * often misheard by the transcription of its recording.
   */
  said: string;
}

/**
 * The count goes on at the last month that was heard, one before or one after it, and then month by
 * month. Starting over, a gap or a repeat fails.
 */
function continued(heard: number[], said: number[]): string[] {
  const last = heard.at(-1);
  const [first] = said;
  if (last === undefined) return ['not_playing_before'];
  if (first === undefined) return ['not_continued'];
  const steps = said.every((month, i) => i === 0 || month === said[i - 1]! + 1);
  return [
    ...(Math.abs(first - last) <= 1 ? [] : ['wrong_place']),
    ...(steps ? [] : ['gap_or_repeat']),
    // The month it starts at and two more, or all that are left.
    ...(said.length >= Math.min(3, december + 1 - first) ? [] : ['not_continued']),
  ];
}

function sameCall({ marks, droppedAt, returnedAt }: Reconnected): string[] {
  const calls = marks.filter(({ what }) => what === 'call').length;
  const ready = marks.find(({ at, what }) => what === 'ready' && at >= droppedAt);
  const asked = marks.filter(({ what }) => what === 'continuation').length;
  return [
    ...(calls === 1 ? [] : ['not_the_same_call']),
    ...(ready && ready.at - returnedAt <= disturbanceLimits.returnMs ? [] : ['no_return']),
    ...(asked === 0 ? ['no_continuation'] : []),
    ...(asked > 1 ? ['continued_twice'] : []),
  ];
}

export function judgeReconnect(run: Reconnected): Verdict {
  const { reached, playing, before, after, answer, said, language } = run;
  if (!reached) return unchecked('not_reached');
  if (before === null || after === null || answer === null) return unchecked('not_transcribed');
  const heard = monthsIn(before, language);
  return verdict([
    ...(playing ? [] : ['not_playing_before']),
    ...sameCall(run),
    ...continued(heard, monthsIn(after, language)),
    ...(answer !== '' && sum.test(said) ? [] : ['no_new_answer']),
  ]);
}
