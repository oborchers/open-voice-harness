import type { ConversationView, TranscriptEntry } from '@ovh/core/contracts';

/**
 * One unbroken run of a conversation's transcript, oldest entry first, and what lies beyond it.
 * Both edges are always named, so a run that reaches an end replaces the cursor that was there.
 */
export interface HistoryRun {
  entries: TranscriptEntry[];
  /** Set while older entries exist. Pass it as `before`. */
  older: number | undefined;
  /** Set while newer entries exist. Pass it as `after`. */
  newer: number | undefined;
}

const join = (first: readonly TranscriptEntry[], second: readonly TranscriptEntry[]) =>
  [...new Map([...first, ...second].map((entry) => [entry.sequence, entry])).values()].sort(
    (a, b) => a.sequence - b.sequence,
  );

export const runOf = (view: ConversationView): HistoryRun => ({
  entries: view.entries,
  older: view.previousCursor,
  newer: view.nextCursor,
});

/** An older window goes in front. A later read of the same entries replaces them. */
export const withOlder = (run: HistoryRun, view: ConversationView): HistoryRun => ({
  entries: join(view.entries, run.entries),
  older: view.previousCursor,
  newer: run.newer,
});

/** Entries after the run's end extend it. */
export const withNewer = (run: HistoryRun, view: ConversationView): HistoryRun => ({
  entries: join(run.entries, view.entries),
  older: run.older,
  newer: view.nextCursor,
});

/**
 * The newest window, read again. It joins the run when they overlap, and the older entries
 * stay. When entries arrived in between that it does not reach, it replaces the run, because
 * the run would otherwise hide a gap.
 */
export function withLatest(run: HistoryRun, view: ConversationView): HistoryRun {
  const first = view.entries[0]?.sequence;
  const last = run.entries.at(-1)?.sequence;
  if (first === undefined || last === undefined || first > last) return runOf(view);
  const kept = run.entries.filter((entry) => entry.sequence < first);
  return {
    entries: [...kept, ...view.entries],
    older: kept.length ? run.older : view.previousCursor,
    newer: undefined,
  };
}
