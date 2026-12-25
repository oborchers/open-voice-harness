/** The caller of a paid run: the web app in a real browser, against the local replacement. */
import { expect, test } from 'bun:test';
import { probeCases } from '../live/tool-choice/cases';
import { browserClient } from '../live/tool-choice/client';
import { providerIds } from '../live/tool-choice/providers';
import { runOnce } from '../live/tool-choice/run';
import { replacementTiming } from '../live/tool-choice/session';

for (const provider of providerIds) {
  test(`the probe types into a ${provider} call of the web app`, async () => {
    const result = await runOnce({
      provider,
      probe: probeCases[0]!,
      secret: () => undefined,
      connect: browserClient,
      timing: { ...replacementTiming, readyMs: 20000, maxMs: 15000, quietMs: 1000 },
      maxCostUsd: 0.1,
      replacement: 'faithful',
    });
    expect({ failures: result.failures, errors: result.errors }).toEqual({
      failures: [],
      errors: [],
    });
  }, 60000);
}
