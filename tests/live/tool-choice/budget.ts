/** What one run cost, as far as the limit needs to know. */
export interface Charge {
  knownUsd: number;
  /** The most the run can have cost. Absent when an open amount has no limit. */
  boundUsd?: number;
  /** Paid beside the call, for the transcription of a recording. */
  transcriptionUsd?: number;
}

/** Stops before a run could pass the limit. A run without an upper bound counts as its reservation. */
export class ProbeBudget {
  spentUsd = 0;
  private readonly observed = new Map<string, number>();
  constructor(readonly limitUsd: number) {
    if (!Number.isFinite(limitUsd) || limitUsd < 0 || limitUsd > 5)
      throw new Error('The cost limit must be between 0 and 5 USD');
  }
  /** The amount set aside for the next run, or undefined when it no longer fits. */
  reserve(provider: string, floorUsd: number): number | undefined {
    const amount = Math.max(floorUsd, this.observed.get(provider) ?? 0);
    // The tolerance keeps a limit that divides evenly from losing its last run to rounding.
    return this.spentUsd + amount > this.limitUsd + 1e-9 ? undefined : amount;
  }
  charge(provider: string, run: Charge, reservedUsd: number): number {
    const call = run.boundUsd ?? Math.max(run.knownUsd, reservedUsd);
    const amount = call + (run.transcriptionUsd ?? 0);
    this.spentUsd += amount;
    this.observed.set(provider, Math.max(amount, this.observed.get(provider) ?? 0));
    return amount;
  }
}
