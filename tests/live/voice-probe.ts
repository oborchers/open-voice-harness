/** Explicit, single paid probe. Never run by the normal check. No automatic retries. */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { browserVoice, type BrowserVoice } from './browser-voice';
import { pcmWave } from './pcm-wave';
import { book } from './tool-choice/ledger';
import { newSetup } from './tool-choice/new-setup';

const [inputPath, reportPath, questionPath] = process.argv.slice(2);
if (inputPath === '--reasoning-update') {
  const { probeReasoning } = await import('./reasoning-probe');
  process.exit(await probeReasoning(reportPath ?? '', questionPath ?? ''));
}
if (!inputPath || !reportPath)
  throw new Error('Usage: voice-probe.ts <question.wav> <report.json>');
if (!process.env['OPENAI_API_KEY'])
  throw new Error('Run through the existing secret-provider wrapper');
const input = await pcmWave(inputPath);
// The cost of this one short call is not counted, so its cap stays booked.
book('voice', 'gpt-live', 0.15);
const root = mkdtempSync(join(tmpdir(), 'ovh-live-probe-'));
const home = join(root, 'global');
mkdirSync(join(home, 'profiles/german'), { recursive: true });
writeFileSync(
  join(home, 'profiles/german/profile.toml'),
  (await Bun.file('examples/german/profile.toml').text()).replace(
    '[profile.live.adapters.gpt-live]',
    '[profile.live.adapters.gpt-live]\nmaxSessionSeconds = 45',
  ),
);
const runtime = start({ cwd: root, home, profile: 'german', port: 0 });
const baseline = performance.now();
let reason: string | undefined;
let finish!: (value: string) => void;
const finished = new Promise<string>((resolve) => {
  finish = (value) => {
    reason ??= value;
    resolve(reason);
  };
});
let confirmUsage!: () => void;
const usageDone = new Promise<void>((resolve) => {
  confirmUsage = resolve;
});
let usageObserved = false;
let billedSeconds: number | null = null;
let readyAt: number | null = null;
let transcript = '';
let userTranscript = '';
let voice: BrowserVoice | undefined;
const arithmetic = () => /vier|\b4\b/i.test(transcript);
let spoken: Promise<unknown> | undefined;
let checking = false;
/** A matching transcript counts only with the whole question sent and audible audio received. */
async function confirmAnswer() {
  if (checking) return;
  checking = true;
  await spoken;
  await voice?.audible();
  finish('answer_observed');
}
const errors: string[] = [];
const unsubscribe = runtime.live.subscribe((event) => {
  if (event.type === 'ready') {
    readyAt = performance.now() - baseline;
    // The browser unmutes its microphone once its own media connection is up.
    setTimeout(() => {
      spoken = voice?.speak();
      spoken?.catch(() => finish('client_error'));
    }, 1500);
  }
  if (event.type === 'usage') {
    usageObserved = true;
    billedSeconds = event.seconds ?? null;
    confirmUsage();
  }
  if (event.type === 'transcript') {
    if (event.role === 'assistant') transcript += event.text;
    else userTranscript += event.text;
    if (arithmetic()) void confirmAnswer().catch(() => finish('client_error'));
  }
  if (event.type === 'error') {
    errors.push(event.code);
    finish('provider_error');
  }
});
const deadline = setTimeout(() => finish('deadline'), 30000);
const interrupt = () => finish('signal');
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  voice = await browserVoice(input, runtime.url);
  await finished;
  clearTimeout(deadline);
  await voice.end().catch(() => {});
  let releaseWait: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    usageDone,
    new Promise<void>((resolve) => {
      releaseWait = setTimeout(resolve, 2500);
    }),
  ]);
  clearTimeout(releaseWait);
  const success = reason === 'answer_observed' && usageObserved && !errors.length;
  const report = {
    success,
    reason,
    model: newSetup('gpt-live').model,
    voice: runtime.config.values.profile.live.adapters?.['gpt-live']?.voice,
    transport: 'webrtc',
    elapsedMs: performance.now() - baseline,
    readyAtMs: readyAt,
    userTranscript,
    assistantTranscript: transcript,
    providerClosedAcknowledged: usageObserved,
    billedLiveSeconds: billedSeconds,
    estimatedLiveUsd: billedSeconds === null ? null : (billedSeconds * 0.05) / 60,
    backendCostUsd: null,
    backendCostNote: 'Backend tokens are not a complete cost ledger in this increment.',
    errors,
  };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  process.exitCode = success ? 0 : 1;
} finally {
  clearTimeout(deadline);
  unsubscribe();
  await voice?.close();
  runtime.close();
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  rmSync(root, { recursive: true, force: true });
}
