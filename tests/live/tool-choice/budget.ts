/** What one run cost, as far as the limit needs to know. */
export interface Charge {
  knownUsd: number;
  /** The most the run can have cost. Absent when an open amount has no limit. */
  boundUsd?: number;
  /** Paid beside the call, for the transcription of a recording. */
  transcriptionUsd?: number;
}

/** Where amounts are kept beyond this process, see `SpendLedger`. */
export interface Book {
  reserve(spender: string, usd: number): number | undefined;
  settle(booking: number, usd: number): void;
}

/** Stops before a run could pass the limit. A run without an upper bound counts as its reservation. */
export class ProbeBudget {
  spentUsd = 0;
  private readonly observed = new Map<string, number>();
  private booking: number | undefined;
  constructor(
    readonly limitUsd: number,
    private readonly book?: Book,
  ) {
    if (!Number.isFinite(limitUsd) || limitUsd < 0 || limitUsd > 5)
      throw new Error('The cost limit must be between 0 and 5 USD');
  }
  /**
   * The amount set aside for the next run, or undefined when it no longer fits. `heldUsd` is the
   * most that the run can spend before its call ends, and the book holds it until the run is told.
   */
  reserve(spender: string, floorUsd: number, heldUsd = 0): number | undefined {
    const amount = Math.max(floorUsd, this.observed.get(spender) ?? 0);
    // The tolerance keeps a limit that divides evenly from losing its last run to rounding.
    if (this.spentUsd + amount > this.limitUsd + 1e-9) return undefined;
    if (this.book) {
      this.booking = this.book.reserve(spender, Math.max(amount, heldUsd));
      if (this.booking === undefined) return undefined;
    }
    return amount;
  }
  charge(spender: string, run: Charge, reservedUsd: number): number {
    const call = run.boundUsd ?? Math.max(run.knownUsd, reservedUsd);
    const amount = call + (run.transcriptionUsd ?? 0);
    this.spentUsd += amount;
    // The transcription comes on top of each run, so it is no part of the next reservation.
    this.observed.set(spender, Math.max(call, this.observed.get(spender) ?? 0));
    if (this.booking !== undefined) this.book!.settle(this.booking, amount);
    this.booking = undefined;
    return amount;
  }
  /** A run that broke off: what it cost is unknown, so the book keeps all that it held. */
  lose(reservedUsd: number): void {
    this.spentUsd += reservedUsd;
    this.booking = undefined;
  }
}
