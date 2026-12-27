import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSettings } from '@ovh/core/contracts';
import { start } from '@ovh/server';
import { beforeDeadline, connectOnce, evidence } from './reasoning-evidence';
import { browserVoice } from './browser-voice';
import { gptSignaling } from './transport';
import { pcmWave } from './pcm-wave';
import { book } from './tool-choice/ledger';
import { newSetup } from './tool-choice/new-setup';

const gpt = newSetup('gpt-live');
const profile = `config_version=1
[profile]
prompt="For every user question, delegate it to your reasoning backend once, wait for the result, and then read it aloud. Stay silent before a user request."
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model=${JSON.stringify(gpt.model)}
responsesModel=${JSON.stringify(gpt.settings['responsesModel'])}
responsesEffort="low"
maxSessionSeconds=30
maxCostUsd=0.50
[profile.live.adapters.gpt-live.options.responses]
max_output_tokens=128
tool_choice="none"
`;

/** Resolves when the server reports the call ready. */
function ready(runtime: ReturnType<typeof start>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    runtime.live.subscribe((event) => {
      if (event.type === 'ready') resolve();
      if (event.type === 'error') reject(new Error(event.providerMessage ?? event.message));
    });
    signal.addEventListener(
      'abort',
      () => reject(new Error('Probe deadline reached', { cause: signal.reason })),
      { once: true },
    );
  });
}

async function change(runtime: ReturnType<typeof start>, signal: AbortSignal) {
  const url = new URL('/v1/settings/live', runtime.url);
  const updated = await fetch(url, {
    method: 'PUT',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      adapters: {
        'gpt-live': {
          configVersion: 1,
          values: { responsesModel: 'gpt-6.1-terra', responsesEffort: 'medium' },
        },
      },
    }),
    signal,
  });
  if (!updated.ok)
    throw new Error(`Settings returned HTTP ${updated.status}: ${await updated.text()}`);
  const initial = ((await updated.json()) as LiveSettings).call;
  if (!initial) throw new Error('Settings response did not contain a call status');
  return initial;
}

export async function probeReasoning(reportPath: string, questionPath: string): Promise<number> {
  if (!reportPath || !questionPath)
    throw new Error('Usage: bun run test:live --reasoning-update <report.json> <question.wav>');
  const samples = await pcmWave(questionPath);
  if (samples.length > 24000 * 6) throw new Error('Use a WAV with at most six seconds of audio');
  if (!process.env['OPENAI_API_KEY'])
    throw new Error('Run through the existing secret-provider wrapper');
  // The cost of the call is not counted, so its cap stays booked.
  book('reasoning', 'gpt-live', 0.5);
  const root = mkdtempSync(join(tmpdir(), 'ovh-live-reasoning-'));
  const cleanup: (() => unknown)[] = [() => rmSync(root, { force: true, recursive: true })];
  const provider = evidence();
  const outcome: {
    initial?: LiveSettings['call'];
    observed?: LiveSettings['call'];
    acknowledgment?: object;
    delegated?: object;
    failure?: string;
  } = {};
  const started = performance.now();
  try {
    writeFileSync(join(root, 'config.toml'), profile);
    const runtime = start(
      { cwd: root, home: root, port: 0 },
      {
        webRtc: gptSignaling('OPENAI_API_KEY', undefined, connectOnce(provider.observe)),
        liveModelGet: () => Promise.resolve({ data: [{ id: gpt.model }] }),
      },
    );
    cleanup.unshift(runtime.close);
    const signal = AbortSignal.timeout(25000);
    const connected = ready(runtime, signal);
    const voice = await browserVoice(samples, runtime.url);
    cleanup.unshift(voice.close);
    await connected;
    // The browser unmutes its microphone once its own media connection is up.
    await Bun.sleep(1500);
    outcome.initial = await change(runtime, signal);
    if (outcome.initial.status === 'applied') {
      outcome.acknowledgment = await beforeDeadline(provider.update, signal);
      await voice.speak();
      outcome.delegated = await beforeDeadline(provider.delegated, signal);
      await beforeDeadline(provider.spoken, AbortSignal.timeout(1800)).catch(() => {});
    }
    const latest = await fetch(new URL('/v1/settings/live', runtime.url), { signal });
    if (latest.ok) {
      const status = ((await latest.json()) as LiveSettings).call;
      if (status) outcome.observed = status;
    }
    await voice.end();
    await beforeDeadline(provider.closed, AbortSignal.timeout(1000)).catch(() => {});
  } catch (error) {
    outcome.failure = error instanceof Error ? error.message : String(error);
  } finally {
    for (const close of cleanup) await close();
  }
  const report = {
    elapsedMs: Math.round(performance.now() - started),
    ...outcome,
    ...provider.report(),
  };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  return outcome.observed?.status === 'applied' &&
    outcome.delegated &&
    'matchesRequestedModel' in outcome.delegated &&
    outcome.delegated.matchesRequestedModel
    ? 0
    : 1;
}
