/** The JSON report and the short tables. */
import type { DisturbedResult } from './disturbed';
import type { Answer, FirstAnswerResult, Heard } from './first-answer';
import type { OfferResult } from './offer';
import type { ProviderId } from './providers';
import type { RunResult } from './run';

/** A provider passes with at least 19 of 20 runs. */
const passRate = 0.95;

export interface Summary {
  provider: ProviderId;
  planned: number;
  runs: number;
  passed: number;
  ok: boolean;
  /** Runs whose first acting call was already right, and calls that were refused. */
  firstCallRight: number;
  rejected: number;
}
export function summarize(
  providers: ProviderId[],
  planned: number,
  results: RunResult[],
): Summary[] {
  return providers.map((provider) => {
    const own = results.filter((result) => result.provider === provider);
    const passed = own.filter((result) => result.passed).length;
    const ok = own.length === planned && passed >= Math.ceil(planned * passRate);
    const firstCallRight = own.filter((result) => result.firstCallRight).length;
    const rejected = own.reduce((sum, result) => sum + result.rejected, 0);
    return { provider, planned, runs: own.length, passed, ok, firstCallRight, rejected };
  });
}

/** How a provider took a changed offer. It is a measurement and passes or fails nothing. */
export function summarizeOffers(providers: ProviderId[], offers: OfferResult[]) {
  return providers.map((provider) => {
    const own = offers.filter((offer) => offer.provider === provider);
    const count = (wanted: (offer: OfferResult) => boolean) => own.filter(wanted).length;
    return {
      provider,
      runs: own.length,
      sameTurn: count(({ called }) => called === 'same_turn'),
      nextTurn: count(({ called }) => called === 'next_turn'),
      never: count(({ called }) => called === 'never'),
      notSearched: count(({ called }) => called === 'not_searched'),
      incomplete: count(({ called }) => called === 'incomplete'),
      rightArguments: count(({ rightArguments }) => rightArguments),
      wrapped: count(({ wrapped }) => wrapped),
      removedChecked: count(({ removedChecked }) => removedChecked),
      removedCalled: count(({ removedCalled }) => removedCalled),
    };
  });
}

function aligned(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, index) => Math.max(...rows.map((row) => row[index]!.length)));
  return rows.map((row) =>
    row
      .map((cell, index) => cell.padEnd(widths[index]!))
      .join('  ')
      .trimEnd(),
  );
}

/** Only GPT-Live hands a request to a second model. */
const handoff = (provider: ProviderId, count: number) =>
  provider === 'gemini-live' ? 'n/a' : count ? 'yes' : '-';

/** How long after its first words the model handed off. */
const delay = ({ spokeMs, handoffMs }: RunResult) =>
  spokeMs === null || handoffMs === null ? '' : ` ${((handoffMs - spokeMs) / 1000).toFixed(1)}s`;

export function table(results: RunResult[], summaries: Summary[]): string {
  const rows = results.map((result) => [
    result.provider,
    result.case,
    result.passed ? 'pass' : 'FAIL',
    result.firstCallRight ? 'right' : '-',
    handoff(result.provider, result.handoffs) + delay(result),
    String(result.rejected),
    String(result.steps),
    String(result.searches),
    result.answerMs === null ? '-' : (result.answerMs / 1000).toFixed(1),
    result.knownUsd.toFixed(4),
    String(result.inputTokens ?? '-'),
    [...result.failures, ...result.flaws.map((flaw) => `(${flaw})`)].join(' '),
  ]);
  const totals = summaries.map(
    ({ provider, passed, runs, planned, ok, firstCallRight, rejected }) =>
      `${provider}: ${passed}/${runs} passed, ${planned} planned: ${ok ? 'PASS' : 'FAIL'}. ` +
      `First call right ${firstCallRight}/${runs}, rejected calls ${rejected}.`,
  );
  const header = [
    'provider',
    'case',
    'result',
    'first',
    'handoff',
    'rejected',
    'steps',
    'search',
    'seconds',
    'usd',
    'input tokens',
    'failures (flaws)',
  ];
  const heard = results.flatMap((result) =>
    result.input === 'speech'
      ? [`${result.provider} ${result.case} heard: ${JSON.stringify(result.heard)}`]
      : [],
  );
  return [...aligned([header, ...rows]), '', ...heard, ...totals].join('\n');
}

export function offerTable(
  offers: OfferResult[],
  summaries: ReturnType<typeof summarizeOffers>,
): string {
  const rows = offers.map((offer) => [
    offer.provider,
    offer.language,
    offer.called,
    offer.rightArguments ? 'right' : '-',
    handoff(
      offer.provider,
      offer.turns.reduce((sum, turn) => sum + turn.handoffs, 0),
    ),
    offer.wrapped ? 'yes' : '-',
    offer.removedCalled ? 'CALLED' : offer.removedChecked ? 'left alone' : 'not checked',
    offer.update,
    offer.knownUsd.toFixed(4),
  ]);
  const totals = summaries.map(
    (s) =>
      `${s.provider}: ${s.sameTurn}/${s.runs} same turn, ${s.nextTurn} next turn, ${s.never} never, ` +
      `${s.notSearched} without search, ${s.incomplete} broken off, ${s.wrapped} through mcp_call, ` +
      `removed tool called ${s.removedCalled} of ${s.removedChecked} checked`,
  );
  const header = [
    'provider',
    'lang',
    'new tool',
    'arguments',
    'handoff',
    'mcp_call',
    'removed',
    'update',
    'usd',
  ];
  const heard = offers.flatMap((offer) =>
    offer.input === 'speech'
      ? [
          `${offer.provider} offer-${offer.language} heard: ` +
            JSON.stringify(offer.turns.map((turn) => turn.heard)),
        ]
      : [],
  );
  const title = 'Offer changed during the call';
  return [title, ...aligned([header, ...rows]), '', ...heard, ...totals].join('\n');
}

const start = ({ text, missing, firstSoundMs, file }: Heard) => {
  if (text === null || missing === null) return file ? 'not transcribed' : 'no recording';
  const sound = firstSoundMs === null ? 'no sound' : `sound after ${firstSoundMs} ms`;
  return `${missing.length ? `MISSING "${missing.join(' ')}"` : 'complete'}, ${sound}`;
};
const verdict = ({ complete }: Answer) => {
  if (complete === null) return 'NOT CHECKED';
  return complete ? 'start complete' : 'START NOT COMPLETE';
};
const answerLines = (answer: Answer) => [
  `  answer: ${verdict(answer)}${answer.held ? `, the playback element was ${answer.held}` : ''}`,
  `    played:    ${start(answer.played)}: "${answer.played.text ?? ''}"`,
  `    delivered: ${start(answer.delivered)}: "${answer.delivered.text ?? ''}"`,
  `    provider:  "${answer.said}"`,
];

/** Per run, whether the answer began with its first word. */
export function firstAnswerTable(results: FirstAnswerResult[]): string {
  return results
    .flatMap(({ provider, language, voice, input, answer, errors }) => [
      [`${provider} first-answer-${language} ${input}`, voice].filter(Boolean).join(' '),
      ...(answer ? answerLines(answer) : []),
      // The recording to listen to.
      ...(voice && answer?.played.file ? [`    ${answer.played.file}`] : []),
      ...errors.map((error) => `  error: ${error}`),
    ])
    .join('\n');
}

/** Per run, what became of the disturbed answer and what was heard around it. */
export function disturbedTable(results: DisturbedResult[]): string {
  return results
    .flatMap((result) => {
      const { provider, flow, language, hit, failures, stoppedMs, heard, errors } = result;
      const verdict = hit === null ? 'NOT CHECKED' : hit ? 'pass' : 'FAIL';
      const stopped = stoppedMs === undefined ? [] : [`stopped after ${stoppedMs ?? 'never'} ms`];
      return [
        [`${provider} ${flow}-${language}`, verdict, ...failures, ...stopped].join(' '),
        ...(result.continuation ? [`    continuation: "${result.continuation}"`] : []),
        ...Object.entries(heard ?? {}).map(([part, text]) => `    ${part}: "${text ?? ''}"`),
        ...Object.entries(result.misheard ?? {}).map(
          ([part, text]) => `    first transcription, ${part}: "${text ?? ''}"`,
        ),
        ...errors.map((error) => `  error: ${error}`),
      ];
    })
    .join('\n');
}
