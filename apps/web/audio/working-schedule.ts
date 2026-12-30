/** Quick calls finish inside this delay and stay silent. */
export const workingDelayMs = 2000;

/** The even gap while only an answer from background work is outstanding. It has no end. */
export const waitingGapMs = 10_000;

/** Work that resumes within this pause continues the same wait, as between two model steps. */
export const workingChainGapMs = 3000;

/** Elapsed work time up to which each gap between two tones applies. */
const phases = [
  { until: 20_000, gapMs: 5000 },
  { until: 60_000, gapMs: 10_000 },
];
const longWorkGapMs = 20_000;

/**
 * The gap after a tone at this elapsed work time. A caller hears it many times, so it thins
 * out. It never ends while work runs, so lasting silence means the caller's turn.
 */
export function workingGapMs(elapsedMs: number): number {
  return phases.find((phase) => elapsedMs < phase.until)?.gapMs ?? longWorkGapMs;
}
