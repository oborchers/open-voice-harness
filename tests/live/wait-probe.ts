/**
 * The waiting cases of a Gemini call against Google, paid:
 *
 *   bun run test:wait-live --max-usd 0.3 --report wait.json
 *
 * `--replacement` runs the same against the local stand-in in a real browser and costs nothing.
 */
import { parseArgs } from 'node:util';
import { dataPeer } from '../browser/data-peer';
import { pcmWave } from './pcm-wave';
import { ProbeBudget } from './tool-choice/budget';
import { SpendLedger } from './tool-choice/ledger';
import { redactConsole, takeKeys } from './tool-choice/keys';
import { probeCases } from './tool-choice/cases';
import { probeProviders } from './tool-choice/providers';
import { liveTiming } from './tool-choice/session';
import { prepareRecordings } from './tool-choice/speech';
import { hum, runWait, toolMs, waitFlows, type WaitFlow } from './wait-flows';

const provider = 'gemini-live';
const usage = `Usage: bun tests/live/wait-probe.ts --report <file.json> (--max-usd <0..5> | --replacement)
  [--flow ${waitFlows.join(',')}] [--noise <24 kHz mono PCM16 wav>]
  [--recordings <folder with ${probeCases[0]!.id}.wav, needed outside macOS>]`;

// Before anything else: no key stays where a child process or a diagnostic could read it.
const keys = takeKeys(process.env, [probeProviders[provider].key]);
redactConsole(keys.redact);

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      flow: { type: 'string', default: waitFlows.join(',') },
      noise: { type: 'string' },
      recordings: { type: 'string' },
      report: { type: 'string' },
      'max-usd': { type: 'string' },
      replacement: { type: 'boolean', default: false },
    },
  });
  const flows = values.flow.split(',') as WaitFlow[];
  if (
    !values.report ||
    flows.some((flow) => !waitFlows.includes(flow)) ||
    (!values.replacement && !values['max-usd'])
  )
    throw new Error(usage);
  if (!values.replacement && !keys.get(probeProviders[provider].key))
    throw new Error(`Not set in the environment: ${probeProviders[provider].key}`);
  const noise = values.noise ? await pcmWave(values.noise) : hum();
  // The request of the progress case, made before anything is paid. The stand-in takes no audio.
  const recording =
    values.replacement || !flows.includes('progress')
      ? () => new Int16Array(24_000)
      : await prepareRecordings(
          [probeCases[0]!],
          values.recordings ? { folder: values.recordings } : {},
        );
  const ledger = values.replacement ? undefined : new SpendLedger({ probe: 'wait' });
  const budget = new ProbeBudget(Number(values['max-usd'] ?? 0), ledger);
  const results = [];
  for (const flow of flows) {
    const reserved = values.replacement
      ? 0
      : budget.reserve(provider, probeProviders[provider].reserveUsd);
    if (reserved === undefined) break;
    const result = await runWait(
      flow,
      {
        provider,
        secret: () => keys.get(probeProviders[provider].key),
        ...(values.replacement ? { prepare: dataPeer } : {}),
        timing: { ...liveTiming, maxMs: liveTiming.maxMs + toolMs },
        input: 'speech',
        recording,
        maxCostUsd: reserved,
        ...(values.replacement ? { replacement: 'faithful' as const } : {}),
      },
      noise,
    );
    if (!values.replacement) budget.charge(provider, result, reserved);
    results.push(result);
    // The timeline is long, so it goes into the report alone.
    console.log(JSON.stringify({ ...result, timeline: undefined }, null, 2));
  }
  if (ledger?.stopped) console.log(`Cost limit: ${ledger.stopped}`);
  ledger?.close();
  await Bun.write(values.report, keys.redact(JSON.stringify(results, null, 2)) + '\n');
  console.log(`charged ${budget.spentUsd.toFixed(4)} USD`);
  return results.length === flows.length && results.every(({ passed }) => passed) ? 0 : 1;
}

// An uncaught error would print outside the redacted console.
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(2);
  },
);
