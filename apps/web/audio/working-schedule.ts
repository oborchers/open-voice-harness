/** Quick calls finish inside this delay and stay silent. */
export const workingDelayMs = 1500;

/** Elapsed work time up to which each gap between two tones applies. */
const phases = [
  { until: 15_000, gapMs: 3000 },
  { until: 60_000, gapMs: 6000 },
  { until: 180_000, gapMs: 12_000 },
];

/**
 * The gap after a tone at this elapsed work time. The first seconds carry the doubt, so
 * the tone thins out for long work and ends after three minutes. The result is spoken anyway.
 */
export function workingGapMs(elapsedMs: number): number | undefined {
  return phases.find((phase) => elapsedMs < phase.until)?.gapMs;
}
