/**
 * The microphone case against real providers, paid:
 *
 *   bun run test:microphone-live --max-usd 1 --report microphone.json
 *
 * `--replacement` runs the same against the local stand-in in a real browser and costs nothing.
 */
import { parseArgs } from 'node:util';
import { dataPeer } from '../browser/data-peer';
import { withoutGitEnvironment } from '../../scripts/environment';
import { runMicrophone } from './microphone-flow';
import { ProbeBudget } from './tool-choice/budget';
import { SpendLedger } from './tool-choice/ledger';
import { microphoneUtterance } from './tool-choice/cases';
import { redactConsole, takeKeys } from './tool-choice/keys';
import { probeProviders, providerIds, type ProviderId } from './tool-choice/providers';
import { liveTiming, replacementTiming } from './tool-choice/session';
import { prepareRecordings } from './tool-choice/speech';

const usage = `Usage: bun tests/live/microphone-probe.ts --report <file.json> (--max-usd <0..5> | --replacement)
  [--provider ${providerIds.join(',')}] [--runs 4]
  [--recordings <folder with microphone-{de,en}-{off,ask}.wav, needed outside macOS>]`;

// Before anything else: no key stays where a child process or a diagnostic could read it.
const keys = takeKeys(
  process.env,
  Object.values(probeProviders).map(({ key }) => key),
);
redactConsole(keys.redact);

function options() {
  const { values } = parseArgs({
    options: {
      provider: { type: 'string', default: providerIds.join(',') },
      runs: { type: 'string', default: '4' },
      recordings: { type: 'string' },
      report: { type: 'string' },
      'max-usd': { type: 'string' },
      replacement: { type: 'boolean', default: false },
    },
  });
  const providers = values.provider.split(',') as ProviderId[];
  const runs = Number(values.runs);
  if (
    !values.report ||
    providers.some((id) => !providerIds.includes(id)) ||
    !Number.isInteger(runs) ||
    runs < 1 ||
    (!values.replacement && !values['max-usd'])
  )
    throw new Error(usage);
  const missing = providers.map((id) => probeProviders[id].key).filter((key) => !keys.get(key));
  if (!values.replacement && missing.length)
    throw new Error(`Not set in the environment: ${missing.join(', ')}`);
  return { ...values, report: values.report, providers, runs };
}

async function main(): Promise<number> {
  const { report, providers, runs, recordings, replacement, ...values } = options();
  const commit = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { env: withoutGitEnvironment() });
  // The recordings are made before anything is paid. The stand-in takes no audio.
  const utterances = (['de', 'en'] as const).flatMap((language) => [
    microphoneUtterance(language, 'off'),
    microphoneUtterance(language, 'ask'),
  ]);
  const recording = replacement
    ? () => new Int16Array()
    : await prepareRecordings(utterances, recordings ? { folder: recordings } : {});
  const ledger = replacement ? undefined : new SpendLedger({ probe: 'microphone' });
  const budget = new ProbeBudget(Number(values['max-usd'] ?? 0), ledger);
  const jobs = providers.flatMap((provider) =>
    Array.from({ length: runs }, (_, index) => ({
      provider,
      language: index % 2 ? ('en' as const) : ('de' as const),
    })),
  );
  const results = [];
  for (const { provider, language } of jobs) {
    const { key, reserveUsd } = probeProviders[provider];
    const reserved = replacement ? 0 : budget.reserve(provider, reserveUsd);
    if (reserved === undefined) break;
    const result = await runMicrophone(language, {
      provider,
      secret: () => keys.get(key),
      ...(replacement
        ? {
            prepare: (page) => dataPeer(page, { speaks: true }),
            replacement: 'faithful' as const,
            media: true,
          }
        : {}),
      // Gemini holds silent context until the ready tone counts as heard, at the latest after 4 s,
      // and a stand-in call is shorter than that without these pauses.
      timing: replacement
        ? { ...replacementTiming, readyMs: 20000, maxMs: 15000, pauseMs: 2500 }
        : liveTiming,
      input: 'speech',
      recording,
      // The adapter ends a call that would pass what the book holds for it.
      maxCostUsd: replacement ? 0.1 : Math.min(reserveUsd, budget.limitUsd - budget.spentUsd),
    });
    if (!replacement) budget.charge(provider, result, reserved);
    results.push(result);
    const verdict = result.hit === null ? 'NOT CHECKED' : result.hit ? 'pass' : 'FAIL';
    console.log(
      `${provider} ${language} ${verdict} muted=${result.muted} told=${result.told} heard=${JSON.stringify(result.heard)} answer=${JSON.stringify(result.answer)}`,
    );
    // Without a muted microphone the run says why: what was heard, said and called.
    if (!result.muted) console.log(`  first request: ${JSON.stringify(result.request)}`);
    for (const error of result.errors) console.log(`  ${error}`);
  }
  if (ledger?.stopped) console.log(`Cost limit: ${ledger.stopped}`);
  ledger?.close();
  const full = { commit: commit.stdout.toString().trim(), results };
  await Bun.write(report, keys.redact(JSON.stringify(full, null, 2)) + '\n');
  console.log(`charged ${budget.spentUsd.toFixed(4)} USD`);
  return results.length === jobs.length && results.every(({ hit }) => hit) ? 0 : 1;
}

// An uncaught error would print outside the redacted console.
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(2);
  },
);
