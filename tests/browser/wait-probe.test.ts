/** The noise case in the web app of a real browser, with its speech detection and a stand-in Google. */
import { expect, test } from 'bun:test';
import { browserClient } from '../live/tool-choice/client';
import { replacementTiming } from '../live/tool-choice/session';
import { runWait } from '../live/wait-flows';
import { dataPeer } from './data-peer';

test('a notice behind a noise that Google does not hear goes out after it', async () => {
  const result = await runWait('noise', {
    provider: 'gemini-live',
    secret: () => undefined,
    connect: (url) => browserClient(url, dataPeer),
    timing: { ...replacementTiming, readyMs: 20_000, pauseMs: 500, maxMs: 15_000 },
    input: 'speech',
    recording: () => new Int16Array(),
    maxCostUsd: 0.1,
    replacement: 'faithful',
  });
  expect(result).toMatchObject({
    errors: [],
    conclusive: true,
    pageHeard: true,
    googleHeard: false,
    sentWhileHearing: false,
    passed: true,
  });
}, 60_000);
