import { resolve } from 'node:path';
import { Store, externalEnvelope, parseSummaryResult, profileText } from '@ovh/core';
import {
  FakeSummarizer,
  ResponsesSummarizer,
  summaryDefaults,
  summaryInstructions,
  summaryEndpoint,
} from '@ovh/live';
import { openDatabase } from '../../packages/server/src/platform/database';
import { digest, clock, identity } from '../../packages/server/src/platform/runtime';
import { summaryTransport } from '../../packages/server/src/platform/summary';

// One explicitly invoked request only. No retries and no conversation/provider connection.
const args = process.argv.slice(2);
const value = (name: string) => args[args.indexOf(name) + 1];
const maxUsd = args.includes('--max-usd') ? Number(value('--max-usd')) : NaN;
if (
  !Number.isFinite(maxUsd) ||
  maxUsd <= 0 ||
  maxUsd > 0.01 ||
  !args.includes('--requests') ||
  value('--requests') !== '1'
)
  throw new Error('Require --max-usd in (0,0.01] and --requests 1');
const fake = args.includes('--fake');
const path = args.includes('--state') ? value('--state')! : '.ovh/state/summary-probe.sqlite';
const store = new Store(openDatabase(resolve(path)), clock, identity, { digest });
let reservation: number | undefined;
try {
  const id = store.resume('summary-probe').id;
  const material = externalEnvelope(store, id, {
    source: 'runtime',
    kind: 'internal',
    id: 'synthetic_probe',
    time: clock.now(),
    text: JSON.stringify({
      entries: [
        {
          sequence: 1,
          role: 'user',
          text: 'decisions: Use PostgreSQL.\nopenPoints: Who owns the migration?\nnames: Ada\nnumbers: 42 servers',
        },
      ],
      assistantPlayback: 'unknown',
    }),
  });
  const model = fake
    ? new FakeSummarizer()
    : new ResponsesSummarizer({
        ...summaryDefaults,
        // This paid probe opts into a per-request USD ceiling.
        maxOutputTokens: 18512,
        instructions: profileText(summaryInstructions),
        transport: summaryTransport(
          () => () =>
            process.env[
              args.includes('--api-key-env') ? value('--api-key-env')! : 'OPENAI_API_KEY'
            ] ?? '',
          summaryEndpoint,
        ),
      });
  const quote = model.quote(material);
  if (quote > maxUsd) throw new Error('Maximum request charge exceeds --max-usd, no request sent');
  reservation = store.conversation.reserve(quote, maxUsd);
  if (reservation === undefined) throw new Error('Hourly probe budget exhausted, no request sent');
  const result = parseSummaryResult(await model.summarize(material, AbortSignal.timeout(15000)));
  const usd = model.cost(result.usage);
  if (usd > quote) throw new Error('Usage exceeds reservation');
  store.conversation.settle(reservation, usd);
  console.log(JSON.stringify({ fake, model: model.model, quoteUsd: quote, usd, ...result }));
} catch (error) {
  if (
    reservation !== undefined &&
    error instanceof Error &&
    'chargeable' in error &&
    error.chargeable === false
  )
    store.conversation.settle(reservation, 0);
  throw error;
} finally {
  store.close();
}
