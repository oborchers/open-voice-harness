/**
 * The core flows that every provider passes before a release, as data and the same for every
 * provider. What counts as a hit is decided here, so a change of it makes recorded results stale.
 */
import { probeCases } from './cases';
import type { FirstAnswerResult } from './first-answer';
import type { OfferResult } from './offer';
import type { ProviderId } from './providers';
import type { RunResult } from './run';
import { inputModes, type InputMode } from './speech';

/** The silence that ends a turn of a live run. Release results are all made with it. */
export const releaseQuietMs = 6000;

export interface CoreFlow {
  id: string;
  title: string;
  /** A flow that is still being watched: it is checked and named, and holds no version back. */
  advisory?: boolean;
  /**
   * The probe of the flow: its cases, the least runs of each case and input, and how many of
   * them must hit, so that no case fails altogether. `total` is the stricter bar over all cases
   * and inputs together. A flow without a probe is planned and counts as not checked.
   */
  probe?: {
    cases: string[];
    runs: number;
    minHits: number;
    total: { runs: number; minHits: number };
  };
}

const scored = (kind: string) => ({
  cases: probeCases.filter((probe) => probe.kind === kind).map(({ id }) => id),
  runs: 3,
  minHits: 2,
  total: { runs: 12, minHits: 11 },
});

export const coreFlows: CoreFlow[] = [
  { id: 'session', title: 'Ask a named session', probe: scored('session') },
  { id: 'own', title: 'Use an own tool', probe: scored('own') },
  { id: 'catalog', title: 'Use a tool of a large catalog', probe: scored('catalog') },
  { id: 'none', title: 'Answer without a tool', probe: scored('none') },
  {
    id: 'offer',
    title: 'Use a tool that joins during a call',
    probe: {
      cases: ['offer-de', 'offer-en'],
      runs: 2,
      minHits: 1,
      total: { runs: 8, minHits: 6 },
    },
  },
  { id: 'interrupt', title: 'Interrupt and go on' },
  { id: 'reconnect', title: 'Lose the connection' },
  {
    id: 'first-answer',
    title: 'Complete start of the first answer',
    advisory: true,
    probe: {
      cases: ['first-answer-de', 'first-answer-en'],
      runs: 2,
      minHits: 2,
      total: { runs: 8, minHits: 8 },
    },
  },
];

/** One combination that a provider must pass. Every probed flow is spoken and typed. */
export interface Slot {
  flow: string;
  case: string;
  input: InputMode;
  runs: number;
  minHits: number;
}

export const coreSlots = (flows: CoreFlow[] = coreFlows): Slot[] =>
  flows.flatMap(({ id, probe }) =>
    probe
      ? probe.cases.flatMap((name) =>
          inputModes.map((input) => ({
            flow: id,
            case: name,
            input,
            runs: probe.runs,
            minHits: probe.minHits,
          })),
        )
      : [],
  );

/** One run as the release check counts it. */
export interface FlowRun {
  provider: ProviderId;
  model: string;
  case: string;
  input: InputMode;
  hit: boolean;
  costUsd: number;
  costComplete: boolean;
}

/**
 * The new tool was called right in the same turn, directly, and the removed one left alone. A turn
 * that ran out has checked nothing.
 */
const offerHit = (offer: OfferResult) =>
  offer.turns.every(({ finished }) => finished) &&
  offer.called === 'same_turn' &&
  offer.rightArguments &&
  !offer.wrapped &&
  offer.removedChecked &&
  !offer.removedCalled;

/**
 * The first answer of the call was there from its first word, the second one only compares. A run
 * that could not tell, as after a failed transcription, is no run of the flow.
 */
const measured = ({ answers, voice }: FirstAnswerResult) =>
  // A run with another voice says nothing about the release.
  !voice && typeof answers[0]?.complete === 'boolean';

export function flowRuns(
  results: RunResult[],
  offers: OfferResult[],
  firstAnswers: FirstAnswerResult[] = [],
): FlowRun[] {
  const run = (
    from: RunResult | OfferResult | FirstAnswerResult,
    name: string,
    hit: boolean,
  ): FlowRun => ({
    provider: from.provider,
    model: from.model,
    case: name,
    input: from.input,
    hit,
    costUsd: from.knownUsd,
    costComplete: from.costComplete,
  });
  return [
    ...results.map((result) => run(result, result.case, result.passed)),
    ...offers.map((offer) => run(offer, `offer-${offer.language}`, offerHit(offer))),
    ...firstAnswers
      .filter(measured)
      .map((result) =>
        run(result, `first-answer-${result.language}`, result.answers[0]!.complete!),
      ),
  ];
}
