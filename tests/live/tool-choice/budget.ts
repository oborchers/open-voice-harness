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
  private held = 0;
  constructor(
    readonly limitUsd: number,
    private readonly book?: Book,
  ) {
    if (!Number.isFinite(limitUsd) || limitUsd < 0 || limitUsd > 5)
      throw new Error('The cost limit must be between 0 and 5 USD');
  }
  /**
   * The amount set aside for the call of the next run, or undefined when it no longer fits.
   * `extraUsd` is the most that the run pays beside its call, and it has to fit as well.
   */
  reserve(spender: string, callUsd: number, extraUsd = 0): number | undefined {
    const amount = Math.max(callUsd, this.observed.get(spender) ?? 0);
    const held = amount + extraUsd;
    // The tolerance keeps a limit that divides evenly from losing its last run to rounding.
    if (this.spentUsd + held > this.limitUsd + 1e-9) return undefined;
    if (this.book) {
      this.booking = this.book.reserve(spender, held);
      if (this.booking === undefined) return undefined;
    }
    this.held = held;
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
  lose(): void {
    this.spentUsd += this.held;
    this.booking = undefined;
  }
}
