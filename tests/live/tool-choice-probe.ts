/**
 * Does a live model carry out a request with the tools of OVH? Explicit probe, paid unless
 * `--replacement` is given. Never run by the normal check. No automatic retries.
 */
import { parseArgs } from 'node:util';
import { firstAnswerUtterance, offerUtterance, probeCases, selectCases } from './tool-choice/cases';
import { browserClient, recordingClient, socketClient } from './tool-choice/client';
import { openaiTranscribe, transcriptionKey } from './tool-choice/transcribe';
import { disturbances } from './tool-choice/disturbed';
import { interjection, monthTask } from './tool-choice/months';
import { flowRuns } from './tool-choice/flows';
import { redactConsole, takeKeys } from './tool-choice/keys';
import { probeProviders, providerIds, type ProviderId } from './tool-choice/providers';
import { behaviours, type Behaviour } from './tool-choice/replacement';
import { disturbedTable, firstAnswerTable, offerTable, table } from './tool-choice/report';
import { liveTiming, replacementTiming, type Timing } from './tool-choice/session';
import { inputModes, prepareRecordings, type InputMode } from './tool-choice/speech';
import { runSuite } from './tool-choice/suite';
import { checksums } from '../../scripts/release-checksum';
import { cleanTree, record, type Report, type Stamp } from '../../scripts/release-results';
import { withoutGitEnvironment } from '../../scripts/environment';

const usage = `Usage: bun tests/live/tool-choice-probe.ts --max-usd <0..5> --report <file.json>
  [--provider ${providerIds.join(',')}] [--cases <ids or kinds>] [--runs 20]
  [--offer-runs 5] [--first-answer-runs 0] [--first-answer-language de|en]
  [--interrupt-runs 0] [--reconnect-runs 0] [--disturbed-language de|en]
  [--voices <ids of one provider>] [--model <model of one provider>]
  [--input ${inputModes.join('|')}] [--recordings <folder>]
  [--quiet <seconds>] [--replacement ${behaviours.join('|')}] [--record]
   or: bun tests/live/tool-choice-probe.ts --record-reports <report.json,...>`;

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
      'max-usd': { type: 'string' },
      report: { type: 'string' },
      replacement: { type: 'string' },
      input: { type: 'string', default: 'speech' },
      recordings: { type: 'string' },
      quiet: { type: 'string' },
      record: { type: 'boolean', default: false },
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
    !voicesFit(values.voices, voices, providers, answerRuns, values.record) ||
    !modelFits(values.model, providers, values.record) ||
    // The flows that listen are spoken only.
    (input === 'typed' && listened > 0) ||
    // The stand-in sends no audio to record, so they need the real provider.
    (replacement !== undefined &&
      (!(behaviours as readonly string[]).includes(replacement) ||
        values.record ||
        listened > 0)) ||
    // A longer wait or one language is for diagnosis. Release results are all made the same way.
    (values.record && [values.quiet, disturbedLanguage].some((one) => one !== undefined))
  )
    throw new Error(usage);
  return {
    report: values.report,
    record: values.record,
    providers,
    runs,
    offerRuns,
    answerRuns,
    disturbedRuns,
    ...(disturbedLanguage ? { disturbedLanguage } : {}),
    ...(answerLanguage ? { answerLanguage } : {}),
    voices,
    ...(values.model ? { model: values.model } : {}),
    input,
    folder: values.recordings,
    maxUsd: Number(values['max-usd']),
    cases: selectCases(values.cases),
    connect: replacement ? socketClient : browserClient,
    timing,
    ...(replacement ? { replacement } : {}),
  };
}

/** A voice belongs to one provider, and a run with one is no release result. */
function voicesFit(
  given: string | undefined,
  voices: string[],
  providers: ProviderId[],
  answerRuns: number,
  keep: boolean,
): boolean {
  if (given === undefined) return true;
  return voices.length > 0 && providers.length === 1 && answerRuns > 0 && !keep;
}

/** A model belongs to one provider. A comparison with another one is no release result. */
function modelFits(model: string | undefined, providers: ProviderId[], keep: boolean): boolean {
  return model === undefined || (model.length > 0 && providers.length === 1 && !keep);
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
}: Omit<ReturnType<typeof options>, 'report' | 'record' | 'voices'>) {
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
      ...cases.slice(0, runs),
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
function stamp(keep: boolean): Stamp {
  const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { env: withoutGitEnvironment() });
  if (git.exitCode !== 0) throw new Error('Cannot read the commit of this checkout');
  const clean = cleanTree();
  // Before anything is paid: such a run could not be recorded.
  if (keep && !clean)
    throw new Error('--record needs a clean working tree. Commit your changes first.');
  return {
    date: new Date().toISOString().slice(0, 10),
    commit: git.stdout.toString().trim(),
    clean,
    checksums: checksums(),
  };
}

const recorded = (reports: Report[]) => console.log(`recorded in ${record(reports).join(', ')}`);

async function main(): Promise<number> {
  const [first, files, ...rest] = process.argv.slice(2);
  if (first === '--record-reports') {
    if (!files || rest.length) throw new Error(usage);
    // A path named twice would count its runs twice.
    const paths = [...new Set(files.split(','))];
    recorded(await Promise.all(paths.map((path) => Bun.file(path).json() as Promise<Report>)));
    return 0;
  }
  const {
    report,
    record: keep,
    answerRuns,
    answerLanguage,
    voices,
    disturbedRuns,
    disturbedLanguage,
    ...suite
  } = options(process.argv.slice(2));
  const made = stamp(keep);
  const outcome = await runSuite({
    ...suite,
    recording: await recordings({
      ...suite,
      disturbedRuns,
      ...(disturbedLanguage && { disturbedLanguage }),
      answerRuns,
      ...(answerLanguage && { answerLanguage }),
    }),
    ...(answerRuns
      ? {
          firstAnswer: {
            runs: answerRuns,
            ...(answerLanguage && { language: answerLanguage }),
            ...(voices.length && { voices }),
            connect: recordingClient,
            transcribe: openaiTranscribe(() => keys.get(transcriptionKey)),
            folder: `${report.replace(/\.json$/, '')}-first-answer`,
          },
        }
      : {}),
    ...(disturbedRuns.interrupt || disturbedRuns.reconnect
      ? {
          disturbed: {
            ...disturbedRuns,
            ...(disturbedLanguage && { language: disturbedLanguage }),
            connect: recordingClient,
            transcribe: openaiTranscribe(() => keys.get(transcriptionKey)),
            folder: `${report.replace(/\.json$/, '')}-disturbed`,
          },
        }
      : {}),
    keys,
    progress: (line) => console.log(line),
  });
  const runs = flowRuns(outcome.results, outcome.offers, outcome.firstAnswers, outcome.disturbed);
  const full = { stamp: made, ...outcome, runs };
  await Bun.write(report, keys.redact(JSON.stringify(full, null, 2)) + '\n');
  console.log(`input: ${suite.input}`);
  console.log(table(outcome.results, outcome.summaries));
  if (outcome.offers.length) console.log(offerTable(outcome.offers, outcome.offerSummaries));
  if (outcome.firstAnswers.length) console.log(keys.redact(firstAnswerTable(outcome.firstAnswers)));
  if (outcome.disturbed.length) console.log(keys.redact(disturbedTable(outcome.disturbed)));
  console.log(`charged ${outcome.chargedUsd.toFixed(4)} of ${outcome.limitUsd} USD`);
  if (outcome.aborted) console.log(`aborted: ${outcome.aborted}`);
  if (keep) recorded([full]);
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
