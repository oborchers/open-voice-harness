/** A release check with made-up runners, for the tests of the release mode. */
import type { Checksum } from '../../scripts/release-checksum';
import type { Stamp } from '../../scripts/release-results';
import { redactConsole, takeKeys } from '../live/tool-choice/keys';
import { coreFlows } from '../live/tool-choice/flows';
import { newSetup } from '../live/tool-choice/new-setup';
import type { Release } from '../live/tool-choice/release';
import { replacementTiming, type CallRequest } from '../live/tool-choice/session';
import type { Suite } from '../live/tool-choice/suite';

export const provider = 'gemini-live';
const model = newSetup(provider).model;

export const sums = (tools: string) => (flow: string) => {
  const connected = coreFlows.some((entry) => entry.id === flow && entry.connection);
  const all: Checksum = { tools, instructions: 'i', adapters: 'a', defaults: 'd', call: 'c' };
  return { ...all, flows: 'f', ...(connected && { connection: 'n' }) };
};
export const stamp = (tools = 't'): Stamp => ({
  date: '2030-01-02',
  commit: tools === 't' ? 'abc' : 'def',
  clean: true,
  checksums: Object.fromEntries(
    coreFlows.map(({ id }) => [`${provider}/${id}`, sums(tools)(id)]),
  ),
});

const money = { model, provider, knownUsd: 0.01, boundUsd: 0.01, costComplete: true, errors: [] };

/** Every runner of the suite, answering what `hit` says. Null stands for an unmeasured run. */
export function made(hit: (name: string, request: CallRequest) => boolean | null, asked: string[]): Suite {
  const run = (name: string, request: CallRequest) => {
    asked.push(`${name} ${request.input}`);
    return hit(name, request);
  };
  const keys = takeKeys({ GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o' }, [
    'GEMINI_API_KEY',
    'OPENAI_API_KEY',
  ]);
  redactConsole((text) => text)();
  const unused = () => Promise.reject(new Error('unused'));
  const listened = { connect: unused, transcribe: () => Promise.resolve(''), folder: 'out' };
  const disturbed = (flow: 'interrupt' | 'reconnect') => (request: CallRequest) => {
    const { language } = request as CallRequest & { language: string };
    const result = run(`${flow}-${language}`, request);
    return Promise.resolve({ ...money, flow, language, hit: result, failures: [] } as never);
  };
  return {
    providers: [provider],
    cases: [],
    runs: 0,
    offerRuns: 0,
    maxUsd: 5,
    keys,
    connect: unused,
    timing: replacementTiming,
    input: 'speech',
    recording: () => new Int16Array(),
    run: (request) => {
      const passed = run(request.probe.id, request);
      const answer = passed === null ? '' : 'x';
      const errors = passed === null ? ['lost'] : [];
      return Promise.resolve({
        ...{ ...money, case: request.probe.id, input: request.input },
        ...{ passed: Boolean(passed), failures: [], answer, errors },
      } as never);
    },
    offer: (request) => {
      const passed = run(`offer-${request.language}`, request);
      return Promise.resolve({
        ...{ ...money, language: request.language, input: request.input },
        ...{ called: passed ? 'same_turn' : 'none', rightArguments: true, wrapped: false },
        ...{ removedChecked: true, removedCalled: false },
        turns: [{ finished: true, answer: 'x' }],
      } as never);
    },
    firstAnswer: {
      ...listened,
      runs: 1,
      run: (request) => {
        const complete = run(`first-answer-${request.language}`, request);
        const { language, input } = request;
        const answer = { complete, said: 'x' };
        return Promise.resolve({ ...money, language, input, answer } as never);
      },
    },
    disturbed: {
      ...listened,
      interrupt: 1,
      reconnect: 1,
      run: { interrupt: disturbed('interrupt'), reconnect: disturbed('reconnect') },
    },
  };
}

export const madeRelease = (folder: string, hit: Parameters<typeof made>[0]): Release => ({
  ...{ provider, target: '1.2.3', folder, stamp: stamp() },
  suite: made(hit, []),
});
