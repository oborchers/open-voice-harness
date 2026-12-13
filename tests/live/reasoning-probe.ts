import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSettings } from '@ovh/core/contracts';
import { gptAuthorization, gptSocketOptions } from '@ovh/live';
import { start } from '@ovh/server';
import { liveSockets } from '../../packages/server/src/platform/provider';

const profile = `config_version=1
[profile]
prompt="Stay silent without user speech."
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
`;

function connectOnce() {
  const factory = liveSockets({
    ...gptSocketOptions,
    authorization: gptAuthorization(() => process.env['OPENAI_API_KEY']!),
  });
  let opened = false;
  return {
    open(events: Parameters<typeof factory.open>[0]) {
      if (opened) throw new Error('The reasoning probe allows a single provider connection');
      opened = true;
      return factory.open(events);
    },
  };
}

function ready(socket: WebSocket, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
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
      if (event.type === 'ready') resolve();
      if (event.type === 'error')
        reject(new Error(event.providerMessage ?? event.message ?? 'Live error'));
    };
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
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
  // Give asynchronous Responses validation a chance to report after session.updated.
  await Bun.sleep(2000);
  const latest = await fetch(url, { signal });
  if (!latest.ok) throw new Error(`Live settings returned HTTP ${latest.status}`);
  return { initial, observed: ((await latest.json()) as LiveSettings).call };
}

export async function probeReasoning(reportPath: string): Promise<number> {
  if (!reportPath) throw new Error('Usage: bun run test:live --reasoning-update <report.json>');
  if (!process.env['OPENAI_API_KEY'])
    throw new Error('Run through the existing secret-provider wrapper');
  const root = mkdtempSync(join(tmpdir(), 'ovh-live-reasoning-'));
  const cleanup: (() => void)[] = [() => rmSync(root, { force: true, recursive: true })];
  let outcome: Awaited<ReturnType<typeof change>> | { failure: string };
  const started = performance.now();
  try {
    writeFileSync(join(root, 'config.toml'), profile);
    const runtime = start(
      { cwd: root, home: root, port: 0 },
      {
        liveSockets: connectOnce(),
        liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
      },
    );
    cleanup.unshift(runtime.close);
    const socket = new WebSocket(runtime.url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
    cleanup.unshift(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'finish' }));
      socket.close();
    });
    const signal = AbortSignal.timeout(12000);
    await ready(socket, signal);
    outcome = await change(runtime, signal);
  } catch (error) {
    outcome = { failure: error instanceof Error ? error.message : String(error) };
  } finally {
    for (const close of cleanup) close();
  }
  const report = { elapsedMs: Math.round(performance.now() - started), ...outcome };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  return 'observed' in outcome && ['applied', 'rejected'].includes(outcome.observed?.status ?? '')
    ? 0
    : 1;
}
