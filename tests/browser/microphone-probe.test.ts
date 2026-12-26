/** The microphone case in the web app of a real browser, with stand-in providers. */
import { expect, test } from 'bun:test';
import { runMicrophone } from '../live/microphone-flow';
import { providerIds } from '../live/tool-choice/providers';
import { replacementTiming } from '../live/tool-choice/session';
import { dataPeer } from './data-peer';

for (const provider of providerIds) {
  test(`${provider}: the caller turns the microphone on again and asks`, async () => {
    const result = await runMicrophone('de', {
      provider,
      secret: () => undefined,
      prepare: (page) => dataPeer(page, { speaks: true }),
      // A caller needs a moment between the press and the question.
      timing: { ...replacementTiming, readyMs: 20_000, maxMs: 15_000, quietMs: 500, pauseMs: 500 },
      input: 'speech',
      recording: () => new Int16Array(),
      maxCostUsd: 0.1,
      replacement: 'faithful',
      media: true,
    });
    expect(result).toMatchObject({
      errors: [],
      muted: true,
      // The press reached the provider as a note, through the real page and the real server.
      told: true,
      request: { calls: [{ name: 'call_control', status: 'succeeded' }] },
      answer: 'Ja, ich höre dich.',
      calledAgain: false,
      hit: true,
    });
  }, 60_000);
}
