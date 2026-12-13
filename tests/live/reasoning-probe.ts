import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AudioWelcome, LiveSettings } from '@ovh/core/contracts';
import { start } from '@ovh/server';
import { beforeDeadline, connectOnce, evidence, sendQuestion } from './reasoning-evidence';
import { pcmWave } from './pcm-wave';

const profile = `config_version=1
[profile]
prompt="For every user question, delegate it to your reasoning backend once, wait for the result, and then read it aloud. Stay silent before a user request."
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="websocket"
responsesModel="gpt-6-luna"
responsesEffort="low"
maxSessionSeconds=20
maxCostUsd=0.50
[profile.live.adapters.gpt-live.options.responses]
max_output_tokens=128
tool_choice="none"
`;

function ready(socket: WebSocket, signal: AbortSignal) {
  return new Promise<AudioWelcome>((resolve, reject) => {
    let welcome: AudioWelcome | undefined;
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', version: 1 }));
    socket.onerror = () => reject(new Error('Audio relay failed'));
    socket.onclose = () => reject(new Error('Audio relay closed before becoming ready'));
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      const event = JSON.parse(data) as {
        type: string;
        message?: string;
        providerMessage?: string;
      };
      if (event.type === 'welcome') welcome = JSON.parse(data) as AudioWelcome;
      if (event.type === 'ready' && welcome) resolve(welcome);
      if (event.type === 'error')
        reject(new Error(event.providerMessage ?? event.message ?? 'Live error'));
    };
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
  const root = mkdtempSync(join(tmpdir(), 'ovh-live-reasoning-'));
  const cleanup: (() => void)[] = [() => rmSync(root, { force: true, recursive: true })];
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
        liveSockets: connectOnce(provider.observe),
        liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
      },
    );
    cleanup.unshift(runtime.close);
    const socket = new WebSocket(runtime.url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
    cleanup.unshift(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'finish' }));
      socket.close();
    });
    const signal = AbortSignal.timeout(15000);
    const welcome = await ready(socket, signal);
    outcome.initial = await change(runtime, signal);
    if (outcome.initial.status === 'applied') {
      outcome.acknowledgment = await beforeDeadline(provider.update, signal);
      await sendQuestion(socket, welcome, samples, signal);
      outcome.delegated = await beforeDeadline(provider.delegated, signal);
      await beforeDeadline(provider.spoken, AbortSignal.timeout(1800)).catch(() => {});
    }
    const latest = await fetch(new URL('/v1/settings/live', runtime.url), { signal });
    if (latest.ok) {
      const status = ((await latest.json()) as LiveSettings).call;
      if (status) outcome.observed = status;
    }
    socket.send(JSON.stringify({ type: 'finish' }));
    await beforeDeadline(provider.closed, AbortSignal.timeout(1000)).catch(() => {});
  } catch (error) {
    outcome.failure = error instanceof Error ? error.message : String(error);
  } finally {
    for (const close of cleanup) close();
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
