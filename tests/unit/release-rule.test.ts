/** The stages of the release check: when a flow passes, fails or needs more runs. */
import { expect, test } from 'bun:test';
import { flowState, nextSlot, type FlowTallies, type StagedSlot } from '../../scripts/release-rule';
import { coreFlows, coreSlots, type Slot } from '../live/tool-choice/flows';

const planned = (excepted: (slot: Slot) => boolean = () => false): FlowTallies<Slot>[] =>
  coreFlows.map(({ id, probe }) => ({
    total: probe!.total,
    slots: coreSlots()
      .filter((slot) => slot.flow === id && !excepted(slot))
      .map((slot) => ({ slot, tally: { runs: 0, hits: 0, unknown: 0 } })),
  }));

/** Runs the plan to its end, with `hit` telling each run from its number within its flow. */
function measure(
  hit: (flow: string, number: number) => boolean | undefined = () => true,
  flows = planned(),
) {
  const numbers = new Map<string, number>();
  const order: Slot[] = [];
  for (let slot = nextSlot(flows); slot; slot = nextSlot(flows)) {
    const number = (numbers.get(slot.flow) ?? 0) + 1;
    numbers.set(slot.flow, number);
    order.push(slot);
    const { tally } = flows.flatMap((flow) => flow.slots).find((entry) => entry.slot === slot)!;
    const result = hit(slot.flow, number);
    if (result === undefined) tally.unknown++;
    else {
      tally.runs++;
      tally.hits += Number(result);
    }
  }
  const state = Object.fromEntries(
    flows.map((flow, index) => [coreFlows[index]!.id, flowState(flow)]),
  );
  return { order, state, runs: (flow: string) => numbers.get(flow) ?? 0 };
}

const missing =
  (flow: string, ...numbers: number[]) =>
  (name: string, number: number) =>
    name !== flow || !numbers.includes(number);

test('takes 44 runs per provider without a miss, 88 for both', () => {
  const { order, state, runs } = measure();
  expect(order).toHaveLength(44);
  expect(Object.values(state)).toEqual(coreFlows.map(() => 'passed' as const));
  expect(coreFlows.map(({ id }) => runs(id))).toEqual([8, 8, 8, 8, 4, 2, 2, 4]);
});

test.each([
  // flow, misses at these runs, state, runs of the flow
  ['session', [3], 'passed', 12],
  ['session', [3, 11], 'failed', 11],
  ['session', [1, 2], 'failed', 2],
  ['offer', [1], 'passed', 8],
  ['offer', [1, 2], 'passed', 8],
  ['offer', [1, 2, 3], 'failed', 3],
  ['interrupt', [2], 'passed', 4],
  ['interrupt', [1, 2], 'failed', 2],
  ['reconnect', [1], 'passed', 4],
  ['first-answer', [4], 'failed', 4],
  ['first-answer', [1], 'failed', 1],
] as const)('%s with misses at %p ends %s', (flow, numbers, expected, count) => {
  const { state, runs } = measure(missing(flow, ...numbers));
  expect([state[flow], runs(flow)]).toEqual([expected, count]);
});

test('a case that misses both of its runs fails the offer flow, within its total', () => {
  // The first case of the flow runs first in each stage.
  const { state } = measure(missing('offer', 1, 5));
  expect(state['offer']).toBe('failed');
});

test('a failed flow lets the others finish their first stage and starts no second one', () => {
  const miss = (flow: string, number: number) =>
    !(flow === 'first-answer' && number === 1) && !(flow === 'own' && number === 1);
  const { state, runs, order } = measure(miss);
  expect(state).toMatchObject({ 'first-answer': 'failed', own: 'second', session: 'passed' });
  expect([runs('own'), runs('reconnect'), runs('first-answer')]).toEqual([8, 2, 1]);
  expect(order).toHaveLength(8 * 4 + 4 + 2 + 2 + 1);
});

test('makes up for an unknown outcome once for each case', () => {
  const once = measure((flow, number) => (flow === 'interrupt' && number === 1 ? undefined : true));
  expect([once.state['interrupt'], once.runs('interrupt')]).toEqual(['passed', 3]);
  const twice = measure((flow, number) => (flow === 'interrupt' && number <= 2 ? undefined : true));
  // The first case stays unchecked, so the flow does not pass and the second case still runs.
  expect([twice.state['interrupt'], twice.runs('interrupt')]).toEqual(['first', 3]);
});

test('runs no excepted case and allows fewer misses with it', () => {
  const flows = planned((slot) => slot.flow === 'session' && slot.input === 'typed');
  const { runs, state } = measure(missing('session', 1), flows);
  expect([state['session'], runs('session')]).toEqual(['failed', 1]);
});

test('judges a flow without a slot as passed', () => {
  const empty: FlowTallies<StagedSlot> = { total: { runs: 4, minHits: 4 }, slots: [] };
  expect(flowState(empty)).toBe('passed');
});
