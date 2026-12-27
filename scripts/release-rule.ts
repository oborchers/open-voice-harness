/**
 * Whether the runs of a flow prove it, refute it, or are not enough yet. The release mode of the
 * probe plans its runs with this, and the release gate judges them with it.
 */

/** What one case and input was measured with. */
export interface Tally {
  runs: number;
  hits: number;
  /** Attempts that never told their outcome: a crash, an abort or a lost network. */
  unknown: number;
}

/** One case and input of a flow with its stages and its own bar. */
export interface StagedSlot {
  /** The runs of the first stage. */
  first: number;
  /** The runs of both stages together. */
  runs: number;
  /** How many of `runs` must hit. */
  minHits: number;
}

export interface SlotTally<S extends StagedSlot = StagedSlot> {
  slot: S;
  tally: Tally;
}

/** The bar of a flow over all its cases and inputs together. */
export interface Total {
  runs: number;
  minHits: number;
}

export interface FlowTallies<S extends StagedSlot = StagedSlot> {
  total: Total;
  /** Without the excepted cases, so the allowed misses shrink with them. */
  slots: SlotTally<S>[];
}

/** `first` and `second` name the stage that still misses runs. */
export type FlowState = 'passed' | 'failed' | 'first' | 'second';

/** An unknown outcome is made up for once. After the second one the case stays unchecked. */
export const unknownLimit = 2;

export const misses = ({ runs, hits }: Tally) => runs - hits;

export function flowState({ total, slots }: FlowTallies): FlowState {
  const sum = (value: (entry: SlotTally) => number) =>
    slots.reduce((all, entry) => all + value(entry), 0);
  const missed = sum(({ tally }) => misses(tally));
  const full = sum(({ slot }) => slot.runs);
  const allowed = Math.floor((full * (total.runs - total.minHits)) / total.runs);
  if (missed > allowed || slots.some(({ slot, tally }) => misses(tally) > slot.runs - slot.minHits))
    return 'failed';
  if (slots.some(({ slot, tally }) => tally.runs < slot.first)) return 'first';
  if (!missed || slots.every(({ slot, tally }) => tally.runs >= slot.runs)) return 'passed';
  return 'second';
}

/**
 * The case and input of the next run, or undefined when no run can change the outcome any more.
 * Every flow finishes its first stage unless it failed. No second stage starts while a flow has
 * failed, since no release can go out then anyway.
 */
export function nextSlot<S extends StagedSlot>(flows: FlowTallies<S>[]): S | undefined {
  const states = flows.map((flow) => ({ flow, state: flowState(flow) }));
  const open = (stage: 'first' | 'second', wanted: (slot: S) => number) =>
    states
      .filter(({ state }) => state === stage)
      .flatMap(({ flow }) => flow.slots)
      .find(({ slot, tally }) => tally.runs < wanted(slot) && tally.unknown < unknownLimit)?.slot;
  const first = open('first', (slot) => slot.first);
  if (first || states.some(({ state }) => state === 'failed')) return first;
  return open('second', (slot) => slot.runs);
}
