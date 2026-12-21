/** Quick calls finish inside this delay and stay silent. */
export const workingDelayMs = 2000;

/** Elapsed work time up to which each gap between two tones applies. */
const phases = [
  { until: 20_000, gapMs: 5000 },
  { until: 60_000, gapMs: 10_000 },
  { until: 180_000, gapMs: 20_000 },
];

/**
 * The gap after a tone at this elapsed work time. A caller hears it many times, so it thins
 * out for long work and ends after three minutes. The result is spoken anyway.
 */
export function workingGapMs(elapsedMs: number): number | undefined {
  return phases.find((phase) => elapsedMs < phase.until)?.gapMs;
}
