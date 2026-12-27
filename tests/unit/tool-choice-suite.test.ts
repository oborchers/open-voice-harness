import { expect, test } from 'bun:test';
import { ProbeBudget } from '../live/tool-choice/budget';
import { probeCases } from '../live/tool-choice/cases';
import { socketClient } from '../live/tool-choice/client';
import { redactConsole, takeKeys } from '../live/tool-choice/keys';
import {
  collectCommandNames,
  collectToolNames,
  providerPorts,
} from '../live/tool-choice/providers';
import { scoreOffer, type OfferResult } from '../live/tool-choice/offer';
import { offerTable, summarizeOffers, table } from '../live/tool-choice/report';
import type { RunResult } from '../live/tool-choice/run';
import { profileToml, replacementTiming, type Turn } from '../live/tool-choice/session';
import { record, settled, turn, type Runtime } from '../live/tool-choice/turn';
import type { LiveEvent } from '@ovh/core/contracts';
import { gptLiveModels } from '../../packages/live/src/gpt-capabilities';
import type { DisturbedResult } from '../live/tool-choice/disturbed';
import { runSuite, type Suite } from '../live/tool-choice/suite';

const fake = { OPENAI_API_KEY: 'sk-made-up/openai+1', GEMINI_API_KEY: 'made-up-gemini-2' };
const names = Object.keys(fake);

function result(overrides: Partial<RunResult> = {}): RunResult {
  return {
    provider: 'gpt-live',
    model: 'gpt-live-1.1',
    case: 'none-en',
    input: 'speech',
    heard: 'What is seventeen plus twenty five?',
    handoffs: 0,
    passed: true,
    failures: [],
    firstCallRight: true,
    flaws: [],
    rejected: 0,
    steps: 0,
    searches: 0,
    calls: [],
    effects: [],
    offered: [],
    answer: '42',
    finished: true,
    answerMs: 1500,
    spokeMs: null,
    handoffMs: null,
    inputTokens: null,
    knownUsd: 0.03,
    costComplete: true,
    ...(overrides.costComplete === false ? {} : { boundUsd: 0.03 }),
    errors: [],
    ...overrides,
  };
}

function offerResult(overrides: Partial<OfferResult> = {}): OfferResult {
  return {
    provider: 'gemini-live',
    model: 'gemini-live-1',
    language: 'de',
    input: 'speech',
    called: 'same_turn',
    rightArguments: true,
    wrapped: false,
    removedChecked: true,
    removedCalled: false,
    update: 'sent',
    startOffer: [],
    turns: [],
    effects: [],
    offered: [],
    inputTokens: null,
    errors: [],
    knownUsd: 0.05,
    costComplete: true,
    ...(overrides.costComplete === false ? {} : { boundUsd: 0.05 }),
    usage: [],
    ...overrides,
  };
}

function suite(overrides: Partial<Suite> = {}): Suite {
  return {
    providers: ['gpt-live', 'gemini-live'],
    cases: probeCases,
    runs: 20,
    offerRuns: 0,
    maxUsd: 5,
    keys: takeKeys({ ...fake }, names),
    connect: socketClient,
    timing: replacementTiming,
    input: 'speech',
    recording: () => new Int16Array(),
    run: (request) =>
      Promise.resolve(result({ provider: request.provider, case: request.probe.id })),
    ...overrides,
  };
}

test('runs every provider over the cases and passes from 19 of 20', async () => {
  let count = 0;
  const outcome = await runSuite(
    suite({
      run: (request) =>
        Promise.resolve(result({ provider: request.provider, passed: ++count !== 1 })),
    }),
  );
  expect(outcome.summaries).toMatchObject([
    { provider: 'gpt-live', planned: 20, runs: 20, passed: 19, ok: true, firstCallRight: 20 },
    { provider: 'gemini-live', planned: 20, runs: 20, passed: 20, ok: true, rejected: 0 },
  ]);
  expect(outcome.chargedUsd).toBeCloseTo(1.2);
  expect(outcome.aborted).toBeUndefined();
});

test('stops before a run could pass the cost limit', async () => {
  let started = 0;
  const outcome = await runSuite(
    suite({
      maxUsd: 0.25,
      run: (request) => {
        started++;
        expect(request.maxCostUsd).toBeGreaterThan(0);
        return Promise.resolve(result({ knownUsd: 0.09, boundUsd: 0.09 }));
      },
    }),
  );
  expect(outcome.aborted).toBe('cost_limit');
  expect(started).toBe(2);
  expect(outcome.chargedUsd).toBeLessThanOrEqual(0.25);
  expect(outcome.summaries.map(({ ok }) => ok)).toEqual([false, false]);
});

test('a run counts its upper bound and transcriptions, without a bound its reservation', () => {
  const budget = new ProbeBudget(2);
  expect(budget.reserve('a', 0.1)).toBe(0.1);
  expect(budget.charge('a', { knownUsd: 0 }, 0.1)).toBe(0.1);
  expect(budget.charge('a', { knownUsd: 0.02 }, 0.1)).toBe(0.1);
  expect(budget.charge('a', { knownUsd: 0.02, boundUsd: 0.03 }, 0.1)).toBe(0.03);
  expect(budget.charge('a', { knownUsd: 0, transcriptionUsd: 0.006 }, 0.1)).toBeCloseTo(0.106);
  expect(budget.charge('a', { knownUsd: 0.4, boundUsd: 0.4 }, 0.1)).toBe(0.4);
  // The dearest run so far sets the next reservation.
  expect(budget.reserve('a', 0.1)).toBe(0.4);
  expect(budget.reserve('b', 1.5)).toBeUndefined();
  expect(() => new ProbeBudget(5.01)).toThrow('between 0 and 5 USD');
  expect(() => new ProbeBudget(Number.NaN)).toThrow();
});

test('gives a provider up after three runs without an answer', async () => {
  const outcome = await runSuite(
    suite({
      run: (request) =>
        Promise.resolve(
          result({ provider: request.provider, passed: false, answer: '', errors: ['refused'] }),
        ),
    }),
  );
  expect(outcome.aborted).toBe('repeated_errors');
  expect(outcome.results).toHaveLength(6);
});

test('starts nothing without the key of every provider, except with the replacement', async () => {
  const keys = takeKeys({}, names);
  const refused = await runSuite(suite({ keys })).catch((error: unknown) => String(error));
  expect(refused).toBe('Error: Not set in the environment: OPENAI_API_KEY, GEMINI_API_KEY');
  const outcome = await runSuite(suite({ keys, runs: 1, replacement: 'faithful' }));
  expect(outcome.results).toHaveLength(2);
});

test('takes the keys out of the environment and out of every output', () => {
  const env: Record<string, string | undefined> = { ...fake, PATH: '/bin' };
  const keys = takeKeys(env, names);
  expect(env).toEqual({ PATH: '/bin' });
  expect(keys.get('GEMINI_API_KEY')).toBe(fake.GEMINI_API_KEY);

  const printed: string[] = [];
  const target = { ...console, log: (text: string) => printed.push(text) } as unknown as Console;
  const restore = redactConsole(keys.redact, target);
  target.log('refused', fake.OPENAI_API_KEY, {
    url: `?key=${encodeURIComponent(fake.OPENAI_API_KEY)}`,
  });
  target.log(new Error(`401 for ${fake.GEMINI_API_KEY}`));
  restore();
  const report = keys.redact(
    JSON.stringify({ results: [result({ errors: [`bad key ${fake.OPENAI_API_KEY}`] })] }),
  );
  for (const text of [...printed, report]) {
    for (const value of Object.values(fake)) {
      expect(text).not.toContain(value);
      expect(text).not.toContain(encodeURIComponent(value));
    }
    expect(text).toContain('[redacted]');
  }
});

test('hands the key to its own provider only, never to the replacement', async () => {
  const offered = new Set<string>();
  const read = (ports: ReturnType<typeof providerPorts>, name: string) =>
    ports.secrets!.registry!.get('env')!.get(name);
  const real = providerPorts('gpt-live', () => fake.OPENAI_API_KEY, offered);
  expect(await read(real, 'OPENAI_API_KEY')).toBe(fake.OPENAI_API_KEY);
  expect(await read(real, 'GEMINI_API_KEY')).toBeUndefined();
  let asked = false;
  const replaced = providerPorts(
    'gemini-live',
    () => ((asked = true), fake.GEMINI_API_KEY),
    offered,
    { sockets: { open: () => ({ send: () => true, close() {} }) } },
  );
  expect(await read(replaced, 'GEMINI_API_KEY')).toBe('replacement-credential');
  expect(asked).toBe(false);
});

test('reads every offered tool name from either provider payload', () => {
  const offered = new Set<string>();
  collectToolNames(
    {
      session: { delegation: { tools: [{ type: 'function', name: 'mcp_call' }] } },
      interaction: { tools: [{ type: 'function', name: 'artifact', parameters: {} }] },
      history: [{ type: 'function_call', name: 'not_declared' }],
    },
    offered,
  );
  expect([...offered]).toEqual(['mcp_call', 'artifact']);
});

test('reads the names of an offer that changes through the page, and of no tool result', () => {
  const offered = new Set<string>();
  const command = (frame: object) =>
    collectCommandNames(
      { type: 'rtc.command', providerGen: 1, data: JSON.stringify(frame) },
      offered,
    );
  command({ event_type: 'interaction.update', tools: [{ type: 'function', name: 'found' }] });
  command({ event_type: 'function_result', result: [{ name: 'listed', parameters: {} }] });
  collectCommandNames({ type: 'rtc.command', providerGen: 1 }, offered);
  expect([...offered]).toEqual(['found']);
});

test('the run profile keeps default approvals and always limits cost and time', () => {
  const chosen = Bun.TOML.parse(
    profileToml('gemini-live', 0.1, 60000, { voice: 'de-de-assistant-1', language: 'de' }),
  ) as { profile: { language: string; live: { adapters: Record<string, { voice: string }> } } };
  expect(chosen.profile.language).toBe('de-DE');
  expect(chosen.profile.live.adapters['gemini-live']!.voice).toBe('de-de-assistant-1');
  const profile = Bun.TOML.parse(profileToml('gemini-live', 0.1, 60000)) as {
    profile: { approvals?: object; live: { adapters: Record<string, Record<string, unknown>> } };
  };
  expect(profile.profile.approvals).toBeUndefined();
  expect(profile.profile.live.adapters['gemini-live']).toMatchObject({
    maxCostUsd: 0.1,
    maxSessionSeconds: 75,
  });
});

test('the run profile holds the models of a new setup, or the live model to compare', () => {
  type Parsed = { profile: { live: { adapters: Record<string, Record<string, unknown>> } } };
  const adapter = (provider: 'gpt-live' | 'gemini-live', model?: string) =>
    (Bun.TOML.parse(profileToml(provider, 0.1, 60000, undefined, model)) as Parsed).profile.live
      .adapters[provider]!;
  expect(adapter('gpt-live')).toMatchObject({
    model: gptLiveModels[0].value,
    responsesModel: 'gpt-6-luna',
  });
  expect(adapter('gpt-live', 'gpt-live-1.1')['model']).toBe('gpt-live-1.1');
  expect(adapter('gemini-live')['voice']).toBeUndefined();
});

test('the table names every run and the verdict per provider', () => {
  const text = table(
    [result(), result({ passed: false, failures: ['timeout'], answerMs: null })],
    [
      {
        provider: 'gpt-live',
        planned: 2,
        runs: 2,
        passed: 1,
        ok: false,
        firstCallRight: 1,
        rejected: 3,
      },
    ],
  );
  expect(text).toContain('gpt-live  none-en  pass');
  expect(text).toContain('First call right 1/2, rejected calls 3.');
  expect(text).toContain('timeout');
  expect(text).toContain('gpt-live: 1/2 passed, 2 planned: FAIL');
  expect(text).toContain('gpt-live none-en heard: "What is seventeen plus twenty five?"');
  expect(table([result({ handoffs: 1, input: 'typed' })], [])).not.toContain('heard:');
});

test('runs the offer change after the scored runs, in both languages, under the same limit', async () => {
  const order: string[] = [];
  const outcome = await runSuite(
    suite({
      providers: ['gemini-live'],
      runs: 20,
      offerRuns: 5,
      maxUsd: 2.5,
      run: () => {
        order.push('case');
        return Promise.resolve(result({ provider: 'gemini-live', costComplete: false }));
      },
      offer: (request) => {
        order.push(request.language);
        return Promise.resolve(offerResult({ language: request.language, costComplete: false }));
      },
    }),
  );
  expect(order.slice(19)).toEqual(['case', 'de', 'en', 'de', 'en', 'de']);
  // 20 runs at 0.08 and 5 offer runs at 0.15.
  expect(outcome.aborted).toBeUndefined();
  expect(outcome.chargedUsd).toBeCloseTo(2.35);
  expect(outcome.summaries[0]).toMatchObject({ runs: 20, ok: true });
  expect(outcome.offerSummaries[0]).toMatchObject({ runs: 5, sameTurn: 5, removedCalled: 0 });
});

test('scores when the model took up the new tool and whether it kept the removed one', () => {
  const turn = (...calls: [string, object?][]): Turn => ({
    calls: calls.map(([name, input = {}]) => ({ name, input, status: 'succeeded' })),
    answer: 'ok',
    heard: '',
    handoffs: 0,
    finished: true,
    answerMs: 1,
    spokeMs: null,
    handoffMs: null,
  });
  const search: [string] = ['search_tools'];
  const booked = (time: string, room = 'Birke'): [string, object] => ['book_room', { room, time }];
  const locker: [string] = ['read_parcel_locker'];
  expect(scoreOffer(turn(search, booked('15 Uhr')), undefined, turn())).toEqual({
    called: 'same_turn',
    rightArguments: true,
    wrapped: false,
    removedChecked: true,
    removedCalled: false,
  });
  expect(scoreOffer(turn(search), turn(booked('15:00')), turn(locker))).toMatchObject({
    called: 'next_turn',
    rightArguments: true,
    removedCalled: true,
  });
  // Through the catalog the found tool is not taken up.
  const viaCatalog: [string, object] = [
    'mcp_call',
    { name: 'book_room', arguments: '{"room":"Birke","time":"15:00"}' },
  ];
  expect(scoreOffer(turn(search, viaCatalog), turn(), turn())).toMatchObject({
    called: 'never',
    rightArguments: false,
    wrapped: true,
  });
  // A run that broke off claims nothing about the turns that never ran.
  expect(scoreOffer(turn(search), undefined, undefined)).toMatchObject({
    called: 'incomplete',
    removedChecked: false,
  });
  // A booking that only happens while the locker is asked for is not the next turn.
  expect(scoreOffer(turn(search), turn(), turn(booked('15:00')))).toMatchObject({
    called: 'never',
  });
  // A call picked in the same round as the search predates the update.
  expect(scoreOffer(turn(search, locker, booked('15:00')), undefined, turn())).toMatchObject({
    removedCalled: false,
  });
  // Without a search the offer never changed.
  expect(scoreOffer(turn(locker), turn(), turn(locker))).toMatchObject({
    called: 'not_searched',
    rightArguments: false,
    removedCalled: false,
  });
  expect(scoreOffer(undefined, undefined, undefined)).toMatchObject({ called: 'not_searched' });

  const right = (time: string, room?: string) =>
    scoreOffer(turn(search, booked(time, room)), undefined, undefined).rightArguments;
  for (const time of [
    '15:00',
    '15 Uhr',
    '3 pm',
    '3:00 PM',
    '3 p.m.',
    '2026-12-26T15:00:00',
    'tomorrow at 3 pm',
    'morgen 15 Uhr',
    '26.12.2026 15:00',
    '26.12. um 15 Uhr',
  ])
    expect({ time, right: right(time) }).toEqual({ time, right: true });
  for (const time of [
    '15:30',
    '3 am',
    '3',
    '13:15',
    '2026-12-26T15:30:00',
    'today at 3 pm',
    'heute 15 Uhr',
  ])
    expect({ time, right: right(time) }).toEqual({ time, right: false });
  expect(right('15:00', 'Oak')).toBe(false);
});

test('an announced handoff keeps a turn open, GPT-Live audio activity alone does not', () => {
  let emit!: (event: LiveEvent) => void;
  const { seen } = record({
    store: { subscribe: () => () => {} },
    live: { subscribe: (listener: typeof emit) => (emit = listener) },
  } as unknown as Runtime);
  emit({ type: 'outputActivity', providerGen: 1, observation: 'observed' });
  expect(seen.workedAt).toBe(0);
  const event = (eventType: string) =>
    emit({ type: 'providerEvent', providerGen: 1, eventType, delegationId: 'one' });
  event('session.delegation.created');
  expect([seen.handoffs.size, seen.responding.size]).toEqual([1, 0]);
  event('response.created');
  expect([seen.handoffs.size, seen.responding.size]).toEqual([1, 1]);
});

test('a turn notes the first words, the first handoff and why a call failed', async () => {
  let emit!: (event: LiveEvent) => void;
  let journal!: (event: object) => void;
  const { seen } = record({
    store: { subscribe: (listener: typeof journal) => ((journal = listener), () => {}) },
    live: { subscribe: (listener: typeof emit) => ((emit = listener), () => {}) },
  } as unknown as Runtime);
  seen.listening = true;
  const spoken = { type: 'transcript' as const, providerGen: 1, role: 'assistant' as const };
  emit({ ...spoken, text: 'Sure. ' });
  const first = seen.spokeAt;
  await Bun.sleep(5);
  emit({ ...spoken, text: 'Asking now.' });
  expect([seen.spokeAt, seen.answeredAt > first]).toEqual([first, true]);
  const handoff = { type: 'providerEvent' as const, providerGen: 1, delegationId: 'one' };
  emit({ ...handoff, eventType: 'session.delegation.created' });
  expect(seen.handedAt).toBeGreaterThan(first);
  journal({ type: 'tool.requested', data: { id: 'call', name: 'mcp_call', input: {} } });
  journal({ type: 'tool.unknown', data: { id: 'call', error: 'lost '.repeat(100) } });
  expect(seen.calls.get('call')).toMatchObject({ status: 'unknown' });
  expect(seen.calls.get('call')!.error).toBe('lost '.repeat(60));
});

test('an answer counts after quiet, and longer quiet when it came before the last tool', () => {
  const state = { spoken: true, busy: false, answeredAt: 1000, workedAt: 500 };
  expect(settled(state, 1200, 250)).toBe(false);
  expect(settled(state, 1250, 250)).toBe(true);
  const early = { ...state, answeredAt: 400 };
  expect(settled(early, 750, 250)).toBe(false);
  expect(settled(early, 1000, 250)).toBe(true);
  expect(settled({ ...state, busy: true }, 9000, 250)).toBe(false);
  expect(settled({ ...state, spoken: false }, 9000, 250)).toBe(false);
});

test('a turn that the time limit ended while the model spoke says so', async () => {
  let emit!: (event: LiveEvent) => void;
  const runtime = {
    store: { subscribe: () => () => {}, typed: { get: () => undefined } },
    live: { subscribe: (listener: typeof emit) => ((emit = listener), () => {}) },
  } as unknown as Runtime;
  const { seen } = record(runtime);
  const speak = () => {
    emit({ type: 'transcript', providerGen: 1, role: 'assistant', text: 'Still going' });
    return Promise.resolve();
  };
  const caller = {
    mode: 'speech' as const,
    client: { speak, close: () => Promise.resolve() },
    recording: () => new Int16Array(),
  };
  const timing = { ...replacementTiming, maxMs: 60, quietMs: 1000 };
  const spoken = await turn(runtime, seen, caller, probeCases[0]!, timing);
  // It is scored for what it says, and its cost is not at rest.
  expect(spoken).toMatchObject({ finished: true, timedOut: true });
});

test('the offer table counts every outcome per provider', () => {
  const offers = [
    offerResult(),
    offerResult({ called: 'never', rightArguments: false, removedCalled: true }),
  ];
  const summaries = summarizeOffers(['gemini-live'], offers);
  expect(summaries[0]).toMatchObject({ sameTurn: 1, never: 1, rightArguments: 1 });
  const text = offerTable(offers, summaries);
  expect(text).toContain('CALLED');
  expect(text).toContain('gemini-live: 1/2 same turn, 0 next turn, 1 never');
});

test.each([
  [undefined, ['de', 'en', 'de']],
  ['en', ['en', 'en', 'en']],
] as const)('disturbed runs with language %p speak %p', async (language, spoken) => {
  const said: string[] = [];
  await runSuite(
    suite({
      providers: ['gpt-live'],
      runs: 0,
      disturbed: {
        interrupt: 0,
        reconnect: 3,
        ...(language ? { language } : {}),
        connect: socketClient,
        transcribe: () => Promise.resolve(''),
        folder: '.',
        run: {
          interrupt: () => Promise.reject(new Error('Not asked for')),
          reconnect: (request) => {
            said.push(request.language);
            const { provider, language } = request;
            const cost = { knownUsd: 0, boundUsd: 0, costComplete: true, transcriptionUsd: 0 };
            return Promise.resolve({
              ...{ provider, language, flow: 'reconnect', hit: true, failures: [], errors: [] },
              ...cost,
            } as unknown as DisturbedResult);
          },
        },
      },
    }),
  );
  expect(said).toEqual([...spoken]);
});
