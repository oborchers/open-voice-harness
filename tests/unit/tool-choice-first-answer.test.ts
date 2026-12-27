/** The parts of the first answer check that need no browser and no provider. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coreSlots, flowRuns } from '../live/tool-choice/flows';
import { missingStart, type FirstAnswerResult } from '../live/tool-choice/first-answer';
import { redactConsole, takeKeys } from '../live/tool-choice/keys';
import { newSetup } from '../live/tool-choice/new-setup';
import { firstAnswerTable } from '../live/tool-choice/report';
import { runSuite, type Suite } from '../live/tool-choice/suite';
import { replacementTiming } from '../live/tool-choice/session';
import { openaiTranscribe } from '../live/tool-choice/transcribe';
import { pcmWave, waveOf } from '../live/pcm-wave';
import { gate } from '../../scripts/release-gate';
import { writeResults } from '../../scripts/release-results';

const sentence = 'Vor langer Zeit lebte in einem Bergdorf ein alter Uhrmacher.';

test('names the words that are missing at the start and nothing later', () => {
  expect(missingStart(sentence, sentence)).toEqual([]);
  expect(missingStart(sentence, 'vor langer Zeit, lebte im Bergdorf ein Uhrmacher')).toEqual([]);
  expect(missingStart(sentence, 'Zeit lebte in einem Bergdorf ein alter Uhrmacher.')).toEqual([
    'vor',
    'langer',
  ]);
  // A short word that also comes later does not hide a lost start.
  expect(missingStart(sentence, 'ein alter Uhrmacher')).toHaveLength(7);
  expect(missingStart(sentence, '')).toHaveLength(10);
});

test('writes a recording that reads back the same', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-wave-'));
  try {
    const samples = Int16Array.from([0, 1, -1, 32767, -32768]);
    await Bun.write(join(folder, 'a.wav'), waveOf(samples));
    expect(await pcmWave(join(folder, 'a.wav'))).toEqual(samples);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('transcribes with the key of the process and reports a refusal without it', async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let status = 200;
  const send = ((url: string, init: RequestInit) => {
    sent.push({ url, init });
    return Promise.resolve(Response.json({ text: 'Long ago' }, { status }));
  }) as typeof fetch;
  const transcribe = openaiTranscribe(() => 'made-up-key', send);
  expect(await transcribe(waveOf(new Int16Array(2)), 'en')).toBe('Long ago');
  expect(sent[0]!.url).toBe('https://api.openai.com/v1/audio/transcriptions');
  expect(sent[0]!.init.headers).toEqual({ Authorization: 'Bearer made-up-key' });
  const form = sent[0]!.init.body as FormData;
  expect([form.get('model'), form.get('language')]).toEqual(['gpt-4o-mini-transcribe', 'en']);
  status = 401;
  expect(transcribe(waveOf(new Int16Array(2)), 'en')).rejects.toThrow('HTTP 401');
});

const heard = { text: 'x', missing: [], firstSoundMs: 40, file: 'x.wav' };
const answered = (language: 'de' | 'en', complete: boolean): FirstAnswerResult => ({
  provider: 'gemini-live',
  model: 'gemini-live-1',
  language,
  input: 'speech',
  answer: {
    expected: sentence,
    said: sentence,
    played: complete ? heard : { ...heard, missing: ['vor'], firstSoundMs: null },
    delivered: { text: null, missing: null, firstSoundMs: null, file: null },
    held: complete ? null : 'muted',
    complete,
  },
  transcriptionUsd: 0.003,
  codec: 'audio/opus',
  diagnostics: [],
  turns: [],
  effects: [],
  offered: [],
  inputTokens: null,
  errors: complete ? [] : ['late'],
  knownUsd: 0.01,
  costComplete: true,
  boundUsd: 0.01,
  usage: [],
});

test('counts the start of the first answer as the hit of a run and prints both sources', () => {
  const results = [answered('de', true), answered('en', false)];
  expect(flowRuns([], [], results).map((run) => [run.case, run.hit])).toEqual([
    ['first-answer-de', true],
    ['first-answer-en', false],
  ]);
  const unknown = answered('de', true);
  unknown.answer!.complete = null;
  expect(flowRuns([], [], [unknown])).toEqual([]);
  expect(firstAnswerTable([unknown])).toContain('answer: NOT CHECKED');
  const table = firstAnswerTable(results);
  expect(table).toContain('answer: start complete');
  expect(table).toContain('answer: START NOT COMPLETE, the playback element was muted');
  expect(table).toContain('MISSING "vor", no sound');
  expect(table).toContain('delivered: no recording');
  expect(table).toContain('error: late');
});

test('a failed or missing first answer holds the version back, and is checked spoken only', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-first-gate-'));
  const sums = { tools: 't', adapters: 'a', flows: 'f' };
  const check = () => gate({ providers: ['gemini-live'], folder, checksum: () => sums });
  const runs = coreSlots().flatMap((slot) =>
    slot.case === 'first-answer-en'
      ? []
      : Array.from({ length: slot.runs }, () => ({
          provider: 'gemini-live' as const,
          model: newSetup('gemini-live').model,
          case: slot.case,
          input: slot.input,
          hit: slot.flow !== 'first-answer',
          costUsd: 0.01,
          costComplete: true,
        })),
  );
  try {
    const results = coreSlots().flatMap((slot) => {
      const own = runs.filter((run) => run.case === slot.case && run.input === slot.input);
      if (!own.length) return [];
      const { flow, input } = slot;
      return {
        ...{ flow, case: slot.case, input, model: newSetup('gemini-live').model, checksum: sums },
        ...{ version: '1.2.3', date: '2030-01-02', commit: 'abc', costUsd: 0, costComplete: true },
        ...{ runs: own.length, hits: own.filter((run) => run.hit).length, unknown: 0 },
      };
    });
    writeResults({ provider: 'gemini-live', exceptions: [], results }, folder);
    const { open, lines } = check();
    expect(open).toEqual(['gemini-live']);
    expect(lines).toContain('  first-answer-en speech: not checked, no result');
    expect(lines).toContain('  first-answer-de speech: failed, 0 of 2 runs hit');
    expect(lines.join()).not.toContain('first-answer-de typed');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

const suite = (keys: Record<string, string>, asked: string[]): Suite => {
  const taken = takeKeys({ ...keys }, Object.keys(keys));
  redactConsole((text) => text)();
  return {
    providers: ['gemini-live'],
    cases: [],
    runs: 0,
    offerRuns: 0,
    maxUsd: 1,
    keys: taken,
    connect: () => Promise.reject(new Error('unused')),
    timing: replacementTiming,
    input: 'speech',
    recording: () => new Int16Array(),
    firstAnswer: {
      runs: 3,
      connect: () => Promise.reject(new Error('unused')),
      transcribe: () => Promise.resolve(''),
      folder: 'out',
      run: (request) => {
        asked.push(`${request.language} ${request.name} ${String(request.media)}`);
        return Promise.resolve(answered(request.language, true));
      },
    },
  };
};

test('runs the first answer in both languages and needs the key of the transcription', async () => {
  const asked: string[] = [];
  expect(runSuite(suite({ GEMINI_API_KEY: 'g' }, asked))).rejects.toThrow('OPENAI_API_KEY');
  const outcome = await runSuite(suite({ GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o' }, asked));
  expect(asked).toEqual([
    'de gemini-live-de-speech-1 true',
    'en gemini-live-en-speech-2 true',
    'de gemini-live-de-speech-3 true',
  ]);
  expect(outcome.firstAnswers).toHaveLength(3);
  // Each run counts what its call cost and its transcriptions.
  expect(outcome.chargedUsd).toBeCloseTo(0.039);
  // One language only, so that a process stays short.
  asked.length = 0;
  const english = suite({ GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o' }, asked);
  english.firstAnswer = { ...english.firstAnswer!, runs: 1, language: 'en' };
  await runSuite(english);
  expect(asked).toEqual(['en gemini-live-en-speech-1 true']);
});
