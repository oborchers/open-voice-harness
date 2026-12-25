/** The first answer check in a real browser, against a stand-in that sends a tone. */
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sentences } from '../live/tool-choice/cases';
import { recordingClient } from '../live/tool-choice/client';
import { runFirstAnswer } from '../live/tool-choice/first-answer';
import { providerIds } from '../live/tool-choice/providers';
import { replacementTiming } from '../live/tool-choice/session';
import { dataPeer } from './data-peer';

const recording = () =>
  Int16Array.from({ length: 12000 }, (_, i) => Math.round(Math.sin(i / 8) * 8000));

for (const provider of providerIds)
  test(`records the start of both answers of a ${provider} call from two sources`, async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ovh-first-answer-'));
    let turn = 0;
    try {
      const result = await runFirstAnswer({
        provider,
        language: 'de',
        input: 'speech',
        recording,
        folder,
        name: provider,
        // Stands for the transcription: the second recording of each source lacks two words.
        transcribe: () => {
          const text = [
            sentences.de[0],
            sentences.de[0],
            sentences.de[1].split(' ').slice(2).join(' '),
          ][turn++];
          return text ? Promise.resolve(text) : Promise.reject(new Error('No transcription'));
        },
        secret: () => undefined,
        connect: (url) => recordingClient(url, (page) => dataPeer(page, { speaks: true })),
        timing: { ...replacementTiming, readyMs: 20000, maxMs: 15000, quietMs: 2000 },
        maxCostUsd: 0.1,
        replacement: 'faithful',
        media: true,
      });
      expect(result.errors).toEqual(['No transcription']);
      expect(result.codec).toMatch(/audio\/(red|opus)/);
      const [first, second] = result.answers;
      expect(first).toMatchObject({ complete: true, said: sentences.de[0] });
      expect(second).toMatchObject({ complete: false, said: sentences.de[1] });
      expect(second!.played.missing).toEqual(['jeden', 'morgen']);
      expect(second!.delivered).toMatchObject({ text: null, missing: null });
      for (const answer of result.answers)
        for (const source of [answer.played, answer.delivered]) {
          expect(source.firstSoundMs).toBeNumber();
          expect(existsSync(source.file!)).toBe(true);
        }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 90000);
