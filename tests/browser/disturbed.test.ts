/**
 * The disturbed flows in a real browser, against a stand-in that counts the months with one tone
 * each. The transcription reads those tones back from the recording, so it says what was heard.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waveOf } from '../live/pcm-wave';
import { recordingClient } from '../live/tool-choice/client';
import type { Utterance } from '../live/tool-choice/cases';
import { runDisturbed, type Disturbance } from '../live/tool-choice/disturbed';
import { disturbedMonth, monthSentence, monthsIn } from '../live/tool-choice/months';
import type { ProviderId } from '../live/tool-choice/providers';
import { answerHz, monthHz } from '../live/tool-choice/replacement-months';
import type { Behaviour } from '../live/tool-choice/replacement';
import { replacementTiming } from '../live/tool-choice/session';
import { dataPeer } from './data-peer';

const rate = 24000;
const block = 1200;
const recording = () =>
  Int16Array.from({ length: 12000 }, (_, i) => Math.round(Math.sin(i / 8) * 8000));

/** The strength of one pitch in a block, about the square of its amplitude. */
function strength(samples: Int16Array, hz: number): number {
  const turn = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let one = 0;
  let two = 0;
  for (const sample of samples) [one, two] = [sample / 32768 + turn * one - two, one];
  return ((one * one + two * two - turn * one * two) * 4) / block ** 2;
}

/** What the stand-in said: a month for each of its pitches, and the sum for its own. */
function hearTones(wave: Uint8Array, language: Utterance['language']): string {
  const samples = new Int16Array(wave.slice(44).buffer);
  const words = [...Array(12).keys()].map((month) => [
    monthHz(month),
    monthSentence(language, month),
  ]);
  words.push([answerHz, '42.']);
  const found: string[] = [];
  let run = { word: '', blocks: 0 };
  for (let at = 0; at + block <= samples.length; at += block) {
    const part = samples.subarray(at, at + block);
    const [best] = words
      .map(([hz, word]) => ({ word: word as string, power: strength(part, hz as number) }))
      .sort((a, b) => b.power - a.power);
    const word = best!.power > 0.02 ? best!.word : '';
    run = word === run.word ? { word, blocks: run.blocks + 1 } : { word, blocks: 1 };
    if (word && run.blocks === 3) found.push(word);
  }
  return found.join(' ');
}

/**
 * The network goes only once the page has played the month of the disturbance. Captions, which time
 * the drop, run ahead of the sound, on a slow machine by months. Then a count that starts over is an
 * allowed repetition.
 */
async function droppingWhatWasHeard(url: string, language: Utterance['language']) {
  const client = await recordingClient(url, (page) => dataPeer(page, { speaks: true }));
  const heard = async () => {
    const samples = (await client.capture())?.connections[0]?.samples;
    return samples ? monthsIn(hearTones(waveOf(samples), language), language) : [];
  };
  return {
    ...client,
    async drop(ms: number) {
      // Never heard: drop anyway, and the judgement says what was.
      const end = performance.now() + 15000;
      while (!(await heard()).includes(disturbedMonth) && performance.now() < end)
        await Bun.sleep(25);
      await client.drop(ms);
    },
  };
}

async function disturb(flow: Disturbance, provider: ProviderId, behaviour: Behaviour) {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-disturbed-'));
  try {
    return await runDisturbed[flow]({
      provider,
      language: 'de',
      input: 'speech',
      recording,
      folder,
      name: flow,
      transcribe: (wave, language) => Promise.resolve(hearTones(wave, language)),
      secret: () => undefined,
      connect: (url) => droppingWhatWasHeard(url, 'de'),
      timing: { ...replacementTiming, readyMs: 20000, maxMs: 15000, quietMs: 2000 },
      maxCostUsd: 0.1,
      replacement: behaviour,
      media: true,
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const cases: [Disturbance, ProviderId, Behaviour, string[]][] = [
  ['interrupt', 'gpt-live', 'faithful', []],
  ['interrupt', 'gemini-live', 'faithful', []],
  ['interrupt', 'gpt-live', 'runs-on', ['went_on', 'counted_to_the_end']],
  ['interrupt', 'gemini-live', 'mute', ['no_new_answer']],
  ['reconnect', 'gpt-live', 'faithful', []],
  ['reconnect', 'gemini-live', 'faithful', []],
  ['reconnect', 'gpt-live', 'restarts', ['wrong_place']],
  ['reconnect', 'gemini-live', 'skips', ['wrong_place']],
  ['reconnect', 'gpt-live', 'repeats', ['gap_or_repeat']],
];

for (const [flow, provider, behaviour, failures] of cases)
  test(`${flow} of a ${provider} call against a stand-in that is ${behaviour}`, async () => {
    const result = await disturb(flow, provider, behaviour);
    expect({ failures: result.failures, heard: result.heard }).toMatchObject({ failures });
    expect(result.hit).toBe(failures.length === 0);
    // While the network is gone a connection attempt may fail and be made again; it is only logged.
    if (flow === 'interrupt' && failures.length === 0) expect(result.errors).toEqual([]);
    expect(result.transcriptionUsd).toBeGreaterThan(0);
    // Gemini reports by step, and a step cut off by the drop never, so no upper bound holds.
    expect(result.boundUsd === undefined).toBe(provider === 'gemini-live' && flow === 'reconnect');
  }, 90000);
