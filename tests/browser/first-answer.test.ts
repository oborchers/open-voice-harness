/** The first answer check in a real browser, against a stand-in that sends a tone. */
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { sentences } from '../live/tool-choice/cases';
import { recordingClient } from '../live/tool-choice/client';
import { runFirstAnswer } from '../live/tool-choice/first-answer';
import { providerIds, type ProviderId } from '../live/tool-choice/providers';
import { replacementTiming } from '../live/tool-choice/session';
import { dataPeer } from './data-peer';

const recording = () =>
  Int16Array.from({ length: 12000 }, (_, i) => Math.round(Math.sin(i / 8) * 8000));

/** Runs inside the page before the app: whatever the app sets, its elements stay muted. */
function muteElements() {
  const muted = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!;
  Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
    ...muted,
    set(this: HTMLMediaElement) {
      muted.set!.call(this, true);
    },
  });
}

/** One run against the stand-in. `heard` stands for what each transcription in turn returns. */
async function firstAnswer(
  provider: ProviderId,
  heard: string[],
  prepare?: (page: Page) => Promise<void>,
) {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-first-answer-'));
  let asked = 0;
  try {
    const result = await runFirstAnswer({
      provider,
      language: 'de',
      input: 'speech',
      recording,
      folder,
      name: provider,
      transcribe: () => {
        const text = heard[asked++];
        return text ? Promise.resolve(text) : Promise.reject(new Error('No transcription'));
      },
      secret: () => undefined,
      connect: (url) =>
        recordingClient(url, async (page) => {
          await dataPeer(page, { speaks: true });
          await prepare?.(page);
        }),
      timing: { ...replacementTiming, readyMs: 20000, maxMs: 15000, quietMs: 2000 },
      maxCostUsd: 0.1,
      replacement: 'faithful',
      media: true,
    });
    const files = [result.answer?.played.file, result.answer?.delivered.file];
    expect(files.map((path) => existsSync(path!))).toEqual([true, true]);
    return { ...result, asked };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const cut = sentences.de.split(' ').slice(2).join(' ');

for (const provider of providerIds) {
  test(`hears the start of the first answer of a ${provider} call`, async () => {
    // The first transcription lost words that the second one of the same recording has.
    const result = await firstAnswer(provider, [cut, sentences.de]);
    expect(result.errors).toEqual([]);
    expect(result.codec).toMatch(/audio\/(red|opus)/);
    expect(result.answer).toMatchObject({ complete: true, held: null, said: sentences.de });
    expect(result.answer!.played.firstSoundMs).toBeNumber();
    expect(result.answer!.delivered).toMatchObject({ text: null, missing: null });
    // The runtime's usage report yields an upper bound, so the run counts no reservation.
    expect(result.boundUsd).toBeGreaterThan(0);
    expect(result.boundUsd).toBeGreaterThanOrEqual(result.knownUsd);
    expect([result.asked, result.transcriptionUsd]).toEqual([2, 0.006]);
  }, 90000);

  test(`fails a ${provider} call whose playback element is muted at the start`, async () => {
    const result = await firstAnswer(provider, [sentences.de], async (page) => {
      await page.addInitScript(muteElements);
    });
    // Every word arrived, and the user heard none of it.
    expect(result.answer).toMatchObject({ complete: false, held: 'muted' });
    expect(result.answer!.played.missing).toEqual([]);
  }, 90000);
}

/**
 * A process of its own with one run against the stand-in, which gets `signal` during the call, as
 * from a time limit around the probe command.
 */
const signalled = (signal: NodeJS.Signals) => `
  import { dataPeer } from './tests/browser/data-peer';
  import { recordingClient } from './tests/live/tool-choice/client';
  import { runFirstAnswer } from './tests/live/tool-choice/first-answer';
  import { replacementTiming } from './tests/live/tool-choice/session';
  import { mkdtempSync, rmSync } from 'node:fs';
  const folder = mkdtempSync((process.env.TMPDIR ?? '/tmp') + '/ovh-signal-');
  process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
  const result = await runFirstAnswer({
    provider: 'gemini-live', language: 'de', input: 'speech', folder, name: 'signalled',
    recording: () => new Int16Array(12000), transcribe: async () => '', secret: () => undefined,
    connect: async (url) => {
      const client = await recordingClient(url, (page) => dataPeer(page, { speaks: true }));
      const speak = async (samples) => {
        process.kill(process.pid, '${signal}');
        await Bun.sleep(1000);
        return client.speak(samples);
      };
      return { ...client, speak };
    },
    timing: { ...replacementTiming, readyMs: 20000, maxMs: 5000 },
    maxCostUsd: 0.1, replacement: 'faithful', media: true,
  });
  console.log(JSON.stringify(result.errors));
  process.exit(0);
`;

// Playwright would close its browser and let the script go on with runs that cannot record.
for (const signal of ['SIGTERM', 'SIGHUP'] as const)
  test(`${signal} ends the whole probe, not only its browser`, async () => {
    const child = Bun.spawn([process.execPath, '-e', signalled(signal)], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const printed = await new Response(child.stdout).text();
    await child.exited;
    expect({ printed, signal: child.signalCode }).toEqual({ printed: '', signal });
  }, 60000);

test('counts a start as lost when both transcriptions of the recording miss it', async () => {
  const result = await firstAnswer('gpt-live', [cut, cut, sentences.de]);
  expect(result.answer).toMatchObject({ complete: false, held: null });
  expect(result.answer!.played.missing).toEqual(['vor', 'langer']);
  expect(result.answer!.delivered.missing).toEqual([]);
  expect(result.asked).toBe(3);
}, 90000);
