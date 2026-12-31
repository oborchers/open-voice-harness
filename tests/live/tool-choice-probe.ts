/**
 * Does a live model carry out a request with the tools of OVH? Explicit probe, paid unless
 * `--replacement` is given. Never run by the normal check. No automatic retries.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  firstAnswerUtterance,
  offerUtterance,
  probeCases,
  selectCases,
  type ProbeCase,
} from './tool-choice/cases';
import { browserClient, recordingClient, socketClient } from './tool-choice/client';
import { openaiTranscribe, transcriptionKey } from './tool-choice/transcribe';
import { disturbances, type Disturbance } from './tool-choice/disturbed';
import { interjection, monthTask } from './tool-choice/months';
import { coreSlots, releaseQuietMs } from './tool-choice/flows';
import { lockProvider, SpendLedger } from './tool-choice/ledger';
import { runRelease } from './tool-choice/release';
import { redactConsole, takeKeys } from './tool-choice/keys';
import { probeProviders, providerIds, type ProviderId } from './tool-choice/providers';
import { behaviours, type Behaviour } from './tool-choice/replacement';
import { disturbedTable, firstAnswerTable, offerTable, table } from './tool-choice/report';
import { liveTiming, replacementTiming, type Timing } from './tool-choice/session';
import { inputModes, prepareRecordings, type InputMode } from './tool-choice/speech';
import { runSuite } from './tool-choice/suite';
import { checksums } from '../../scripts/release-checksum';
import { gate } from '../../scripts/release-gate';
import { cleanTree, type Stamp } from '../../scripts/release-results';
import { withoutGitEnvironment } from '../../scripts/environment';

const usage = `Usage: bun tests/live/tool-choice-probe.ts --max-usd <0..5> --report <file.json>
  [--provider ${providerIds.join(',')}] [--cases <ids or kinds>] [--runs 20]
  [--offer-runs 5] [--first-answer-runs 0] [--first-answer-language de|en]
  [--interrupt-runs 0] [--reconnect-runs 0] [--disturbed-language de|en]
  [--voices <ids of one provider>] [--model <model of one provider>]
  [--speech-eagerness low|medium|high, GPT-Live only]
  [--input ${inputModes.join('|')}] [--recordings <folder>]
  [--quiet <seconds>] [--replacement ${behaviours.join('|')}] [--target <version>]
   or: bun tests/live/tool-choice-probe.ts --release --provider <id> --target <version>
  --report <file.json> [--max-usd <0..5>] [--recordings <folder>]`;

// Before anything else: no key stays where a child process or a diagnostic could read it.
const keys = takeKeys(process.env, [
  ...new Set([transcriptionKey, ...Object.values(probeProviders).map(({ key }) => key)]),
]);
redactConsole(keys.redact);

function options(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      provider: { type: 'string', default: providerIds.join(',') },
      cases: { type: 'string' },
      runs: { type: 'string', default: '20' },
      'offer-runs': { type: 'string', default: '5' },
      'first-answer-runs': { type: 'string', default: '0' },
      'first-answer-language': { type: 'string' },
      'interrupt-runs': { type: 'string', default: '0' },
      'reconnect-runs': { type: 'string', default: '0' },
      'disturbed-language': { type: 'string' },
      voices: { type: 'string' },
      model: { type: 'string' },
      'speech-eagerness': { type: 'string' },
      'max-usd': { type: 'string' },
      report: { type: 'string' },
      replacement: { type: 'string' },
      input: { type: 'string', default: 'speech' },
      recordings: { type: 'string' },
      quiet: { type: 'string' },
      target: { type: 'string' },
    },
  });
  const providers = values.provider.split(',') as ProviderId[];
  const runs = Number(values.runs);
  const offerRuns = Number(values['offer-runs']);
  const answerRuns = Number(values['first-answer-runs']);
  const voices = values.voices?.split(',').filter(Boolean) ?? [];
  const disturbedRuns = {
    interrupt: Number(values['interrupt-runs']),
    reconnect: Number(values['reconnect-runs']),
  };
  // Heard and judged by sound, so only a real provider and a spoken request serve them.
  const listened = answerRuns + disturbedRuns.interrupt + disturbedRuns.reconnect;
  // Voices are compared by ear, so all of them say the same sentence.
  const answerLanguage = (values['first-answer-language'] ?? (voices.length ? 'de' : undefined)) as
    'de' | 'en' | undefined;
  const disturbedLanguage = values['disturbed-language'] as 'de' | 'en' | undefined;
  const replacement = values.replacement as Behaviour | undefined;
  const input = values.input as InputMode;
  const timing = waiting(replacement ? replacementTiming : liveTiming, values.quiet);
  if (
    !inputModes.includes(input) ||
    ![answerLanguage, disturbedLanguage].every((one) => [undefined, 'de', 'en'].includes(one)) ||
    !values.report ||
    !values['max-usd'] ||
    providers.some((id) => !providerIds.includes(id)) ||
    [runs, offerRuns, answerRuns, ...Object.values(disturbedRuns)].some(
      (count) => !Number.isInteger(count) || count < 0,
    ) ||
    runs + offerRuns + listened === 0 ||
    !voicesFit(values.voices, voices, providers, answerRuns) ||
    !modelFits(values.model, providers) ||
    !eagernessFits(values['speech-eagerness'], providers) ||
    // The flows that listen are spoken only.
    (input === 'typed' && listened > 0) ||
    // The stand-in sends no audio to record, so they need the real provider.
    (replacement !== undefined &&
      (!(behaviours as readonly string[]).includes(replacement) || listened > 0))
  )
    throw new Error(usage);
  return {
    report: values.report,
    target: values.target,
    providers,
    runs,
    offerRuns,
    answerRuns,
    disturbedRuns,
    ...(disturbedLanguage ? { disturbedLanguage } : {}),
    ...(answerLanguage ? { answerLanguage } : {}),
    voices,
    ...(values.model ? { model: values.model } : {}),
    ...(values['speech-eagerness'] ? { speechEagerness: values['speech-eagerness'] } : {}),
    input,
    folder: values.recordings,
    maxUsd: Number(values['max-usd']),
    cases: selectCases(values.cases),
    connect: replacement ? socketClient : browserClient,
    timing,
    ...(replacement ? { replacement } : {}),
  };
}

/** A voice belongs to one provider. */
function voicesFit(
  given: string | undefined,
  voices: string[],
  providers: ProviderId[],
  answerRuns: number,
): boolean {
  if (given === undefined) return true;
  return voices.length > 0 && providers.length === 1 && answerRuns > 0;
}

/** A model belongs to one provider. */
function modelFits(model: string | undefined, providers: ProviderId[]): boolean {
  return model === undefined || (model.length > 0 && providers.length === 1);
}

/** Only GPT-Live has this setting. */
function eagernessFits(given: string | undefined, providers: ProviderId[]): boolean {
  if (given === undefined) return true;
  return ['low', 'medium', 'high'].includes(given) && providers.join() === 'gpt-live';
}

/** `--quiet` waits longer for a late handoff, and a turn may then last that much longer. */
function waiting(timing: Timing, quiet: string | undefined): Timing {
  if (quiet === undefined) return timing;
  const quietMs = Number(quiet) * 1000;
  if (!(quietMs > 0)) throw new Error(usage);
  return { ...timing, quietMs, maxMs: timing.maxMs + Math.max(0, quietMs - timing.quietMs) };
}

/** What the runs of this invocation say. The replacement takes no audio, so it needs none. */
async function recordings({
  cases,
  runs,
  offerRuns,
  answerRuns,
  answerLanguage,
  disturbedRuns,
  disturbedLanguage,
  input,
  folder,
  replacement,
}: {
  cases: ProbeCase[];
  runs: number;
  offerRuns: number;
  answerRuns: number;
  answerLanguage?: 'de' | 'en' | undefined;
  disturbedRuns: Record<Disturbance, number>;
  disturbedLanguage?: 'de' | 'en' | undefined;
  input: InputMode;
  folder: string | undefined;
  replacement?: Behaviour | undefined;
}) {
  if (input === 'typed' || replacement) return () => new Int16Array();
  const languages = (['de', 'en'] as const).slice(0, offerRuns);
  const disturbed = disturbances.flatMap((flow) =>
    (disturbedLanguage ? [disturbedLanguage] : (['de', 'en'] as const))
      .slice(0, disturbedRuns[flow])
      .flatMap((language) => [
        monthTask(language),
        flow === 'interrupt'
          ? interjection(language)
          : probeCases.find(({ id }) => id === `none-${language}`)!,
      ]),
  );
  return prepareRecordings(
    [
      ...cases
        .slice(0, runs)
        .flatMap((probe) => (probe.opening ? [probe.opening, probe] : [probe])),
      ...languages.flatMap((language) =>
        (['ask', 'again', 'gone'] as const).map((turn) => offerUtterance(language, turn)),
      ),
      ...(answerLanguage ? [answerLanguage] : (['de', 'en'] as const).slice(0, answerRuns)).map(
        firstAnswerUtterance,
      ),
      ...disturbed,
    ].filter((entry, i, all) => all.findIndex(({ id }) => id === entry.id) === i),
    folder ? { folder } : {},
  );
}

/** Read before the first run, so an edit during a paid run cannot pass as checked. */
function stamp(): Stamp {
  const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { env: withoutGitEnvironment() });
  if (git.exitCode !== 0) throw new Error('Cannot read the commit of this checkout');
  return {
    date: new Date().toISOString().slice(0, 10),
    commit: git.stdout.toString().trim(),
    clean: cleanTree(),
    checksums: checksums(),
  };
}

/** What the runs that are judged by sound need beside the call. */
function heard(report: string) {
  const transcribe = openaiTranscribe(() => keys.get(transcriptionKey));
  return {
    answers: { connect: recordingClient, transcribe, folder: `${report}-first-answer` },
    disturbed: { connect: recordingClient, transcribe, folder: `${report}-disturbed` },
  };
}

function releaseOptions(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      release: { type: 'boolean' },
      provider: { type: 'string' },
      target: { type: 'string' },
      report: { type: 'string' },
      recordings: { type: 'string' },
      'max-usd': { type: 'string', default: '5' },
    },
  });
  const provider = values.provider as ProviderId;
  const { target, report } = values;
  if (!providerIds.includes(provider) || !target || !report) throw new Error(usage);
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  if (target !== version)
    throw new Error(`--target ${target} is not the version of package.json, ${version}`);
  return { provider, target, report, folder: values.recordings, maxUsd: Number(values['max-usd']) };
}

/** Measures what the release gate still misses of one provider and saves every run at once. */
async function release(argv: string[]): Promise<number> {
  const { provider, target, report, folder, maxUsd } = releaseOptions(argv);
  const made = stamp();
  // Before anything is paid: its results could not be told from those of another state.
  if (!made.clean)
    throw new Error('--release needs a clean working tree. Commit your changes first.');
  const unlock = lockProvider(provider);
  const ledger = new SpendLedger({ probe: 'tool-choice', target });
  try {
    const cases = [...new Set(coreSlots().map((slot) => slot.case))].flatMap(
      (name) => probeCases.find(({ id }) => id === name) ?? [],
    );
    const recording = await recordings({
      cases,
      runs: cases.length,
      offerRuns: 2,
      answerRuns: 2,
      disturbedRuns: { interrupt: 2, reconnect: 2 },
      input: 'speech',
      folder,
    });
    const listened = heard(report.replace(/\.json$/, ''));
    const outcome = await runRelease({
      provider,
      target,
      stamp: made,
      suite: {
        providers: [provider],
        cases,
        runs: 0,
        offerRuns: 0,
        firstAnswer: { runs: 1, ...listened.answers },
        disturbed: { interrupt: 1, reconnect: 1, ...listened.disturbed },
        maxUsd,
        book: ledger,
        keys,
        connect: browserClient,
        timing: { ...liveTiming, quietMs: releaseQuietMs },
        input: 'speech',
        recording,
        progress: (line) => console.log(keys.redact(line)),
      },
    });
    const full = { stamp: made, provider, target, ...outcome };
    await Bun.write(report, keys.redact(JSON.stringify(full, null, 2)) + '\n');
    console.log(`charged ${outcome.chargedUsd.toFixed(4)} USD`);
    if (outcome.aborted)
      console.log(`aborted: ${outcome.aborted}${ledger.stopped ? `, ${ledger.stopped}` : ''}`);
    const { open, lines } = gate({ providers: [provider] });
    console.log(lines.join('\n'));
    return !outcome.aborted && !open.length ? 0 : 1;
  } finally {
    ledger.close();
    unlock();
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.includes('--release')) return release(argv);
  const {
    report,
    target,
    answerRuns,
    answerLanguage,
    voices,
    disturbedRuns,
    disturbedLanguage,
    ...suite
  } = options(argv);
  const made = stamp();
  const listened = heard(report.replace(/\.json$/, ''));
  // Runs against a replacement cost nothing, so none of them is booked.
  const ledger = suite.replacement ? undefined : new SpendLedger({ probe: 'tool-choice', target });
  const outcome = await runSuite({
    ...suite,
    ...(ledger && { book: ledger }),
    recording: await recordings({
      ...suite,
      disturbedRuns,
      disturbedLanguage,
      answerRuns,
      answerLanguage,
    }),
    ...(answerRuns
      ? {
          firstAnswer: {
            runs: answerRuns,
            ...(answerLanguage && { language: answerLanguage }),
            ...(voices.length && { voices }),
            ...listened.answers,
          },
        }
      : {}),
    ...(disturbedRuns.interrupt || disturbedRuns.reconnect
      ? {
          disturbed: {
            ...disturbedRuns,
            ...(disturbedLanguage && { language: disturbedLanguage }),
            ...listened.disturbed,
          },
        }
      : {}),
    keys,
    progress: (line) => console.log(line),
  });
  ledger?.close();
  const full = { stamp: made, ...outcome };
  await Bun.write(report, keys.redact(JSON.stringify(full, null, 2)) + '\n');
  console.log(`input: ${suite.input}`);
  console.log(table(outcome.results, outcome.summaries));
  if (outcome.offers.length) console.log(offerTable(outcome.offers, outcome.offerSummaries));
  if (outcome.firstAnswers.length) console.log(keys.redact(firstAnswerTable(outcome.firstAnswers)));
  if (outcome.disturbed.length) console.log(keys.redact(disturbedTable(outcome.disturbed)));
  console.log(`charged ${outcome.chargedUsd.toFixed(4)} of ${outcome.limitUsd} USD`);
  if (outcome.aborted)
    console.log(`aborted: ${outcome.aborted}${ledger?.stopped ? `, ${ledger.stopped}` : ''}`);
  const scored = !suite.runs || outcome.summaries.every(({ ok }) => ok);
  return !outcome.aborted && scored ? 0 : 1;
}

// An uncaught error would print outside the redacted console.
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(2);
  },
);
