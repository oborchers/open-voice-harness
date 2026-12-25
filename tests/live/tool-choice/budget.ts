/** Stops before a run could pass the limit. A run of unknown cost counts as its reservation. */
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
  charge(provider: string, knownUsd: number, complete: boolean, reservedUsd: number): number {
    const amount = complete && knownUsd > 0 ? knownUsd : Math.max(knownUsd, reservedUsd);
    this.spentUsd += amount;
    this.observed.set(provider, Math.max(amount, this.observed.get(provider) ?? 0));
    return amount;
  }
}
