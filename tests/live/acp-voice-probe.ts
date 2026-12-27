import { agentLaunchEnvironment } from '@ovh/live';
/** Explicit, single paid probe. Never run by the normal check. No automatic retries. */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { gptSignaling } from './transport';
import { browserVoice, type BrowserVoice } from './browser-voice';
import { observeProviderClose } from './provider-close';
import { book } from './tool-choice/ledger';
import { newSetup } from './tool-choice/new-setup';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';
import type { AgentProcess, JsonValue, LiveSocketFactory } from '@ovh/core/contracts';

async function wave(path: string): Promise<Int16Array> {
  const bytes = await Bun.file(path).bytes();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const label = (offset: number) => new TextDecoder().decode(bytes.subarray(offset, offset + 4));
  if (bytes.length < 44 || label(0) !== 'RIFF' || label(8) !== 'WAVE')
    throw new Error('Expected PCM WAV');
  let valid = false;
  let audio: Int16Array | undefined;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + size > bytes.length) throw new Error('Truncated WAV chunk');
    if (label(offset) === 'fmt ')
      valid =
        size >= 16 &&
        view.getUint16(body, true) === 1 &&
        view.getUint16(body + 2, true) === 1 &&
        view.getUint32(body + 4, true) === 24000 &&
        view.getUint16(body + 14, true) === 16;
    if (label(offset) === 'data')
      audio = Int16Array.from({ length: Math.floor(size / 2) }, (_, i) =>
        view.getInt16(body + i * 2, true),
      );
    offset = body + size + (size % 2);
  }
  if (!valid || !audio?.length) throw new Error('Expected 24 kHz mono PCM16 WAV');
  return audio;
}
const [inputPath, reportPath] = process.argv.slice(2);
if (!inputPath || !reportPath)
  throw new Error('Usage: acp-voice-probe.ts <question.wav> <report.json>');
if (!process.env['OPENAI_API_KEY'])
  throw new Error('Run through the existing secret-provider wrapper');
const input = await wave(inputPath);
// The agent may spend 0.9 USD and the call costs a little. Neither is counted in full.
book('acp-voice', 'gpt-live', 1);
const root = mkdtempSync(join(tmpdir(), 'ovh-acp-voice-'));
const cwd = join(root, 'work');
const home = join(root, 'global');
mkdirSync(cwd);
mkdirSync(home);
writeFileSync(
  join(cwd, 'probe.txt'),
  'Die Testlieferung umfasst sieben blaue Kisten. Prüfcode 731.\n',
);
const profile = (await Bun.file('examples/german/profile.toml').text())
  .replace(
    '[profile.live.adapters.gpt-live]',
    '[profile.live.adapters.gpt-live]\nmaxSessionSeconds = 60',
  )
  .replace(
    'backend_prompt = "',
    'backend_prompt = "Nutze für Dateiaufträge ausschließlich agent_submit mit agent claude. Der Auftrag betrifft probe.txt. Frage nach dem Ergebnis mit status und fasse es vorlesbar zusammen. ',
  );
writeFileSync(
  join(home, 'config.toml'),
  profile +
    '\n' +
    (await Bun.file('examples/acp/claude.toml').text())
      .replace('config_version = 1', '')
      .replace('operationTimeoutMs = 900000', 'operationTimeoutMs = 120000'),
);
let agentCostUsd: number | null = null;
let readObserved = false;
const readCalls = new Set<string>();
let actualAgentModel: JsonValue = null;
const taskStates: string[] = [];
const processes: { pid: number; event: string }[] = [];
const native = new AgentProcesses(agentLaunchEnvironment, {
  onProcess: (pid, event) => processes.push({ pid, event }),
});
// Test-only budget metadata constrains the native SDK. All task dispatch, output,
// permissions and lifecycle still pass through the production ACP backend.
const constrained: AgentProcess = {
  open: async (launch, events) => {
    const channel = await native.open(launch, {
      ...events,
      line: (line) => {
        const value = JSON.parse(line) as { params?: { update?: { [key: string]: JsonValue } } };
        const update = value.params?.update;
        if (update?.['sessionUpdate'] === 'usage_update') {
          const cost = update['cost'] as { amount?: number } | undefined;
          if (typeof cost?.amount === 'number') agentCostUsd = cost.amount;
        }
        if (update?.['sessionUpdate'] === 'tool_call' && /read|lesen/i.test(JSON.stringify(update)))
          readCalls.add(typeof update['toolCallId'] === 'string' ? update['toolCallId'] : '');
        if (
          update?.['sessionUpdate'] === 'tool_call_update' &&
          update['status'] === 'completed' &&
          typeof update['toolCallId'] === 'string' &&
          readCalls.has(update['toolCallId'])
        )
          readObserved = true;
        if (
          update?.['_meta'] &&
          typeof update['_meta'] === 'object' &&
          !Array.isArray(update['_meta'])
        )
          actualAgentModel = update['_meta']['_claude/model'] ?? actualAgentModel;
        events.line(line);
      },
    });
    return {
      close: () => channel.close(),
      send: (line) => {
        const value = JSON.parse(line) as { method?: string; params?: { _meta?: object } };
        if (value.method === 'session/new')
          value.params!._meta = {
            claudeCode: { options: { maxBudgetUsd: 0.9, maxTurns: 3 } },
          };
        channel.send(JSON.stringify(value));
      },
    };
  },
};
let sideband!: LiveSocketFactory;
const providerClose = observeProviderClose({ open: (events) => sideband.open(events) });
const signaling = gptSignaling('OPENAI_API_KEY', undefined, (factory) => {
  sideband = factory;
  return providerClose.sockets;
});
const runtime = start(
  { cwd, home, port: 0 },
  { agents: { processes: constrained }, webRtc: signaling },
);
let taskCompleted = false;
let agentOutput = '';
let completionTranscriptBaseline = 0;
let completionEnergy: Promise<number> | undefined;
const stopRecords = runtime.store.subscribe((event) => {
  if (event.type !== 'record.changed') return;
  const record = event.data as { id?: string; state?: string; data?: { output?: string } };
  if (record.id?.startsWith('task_')) taskStates.push(record.state ?? 'unknown');
  if (record.id?.startsWith('task_') && record.state === 'completed') {
    taskCompleted = true;
    agentOutput = record.data?.output ?? '';
    completionTranscriptBaseline = transcript.length;
    completionEnergy = voice?.received();
    completionEnergy?.catch(() => finish('client_error'));
  }
});
const stopPermissions = runtime.attention.subscribe(() => {
  for (const request of runtime.inputs.list())
    void runtime.inputs
      .answer({ requestId: request.requestId, outcome: 'declined' })
      .catch(() => finish('permission_forward_failed'));
});
const baseline = performance.now();
let reason: string | undefined;
let finish!: (value: string) => void;
const finished = new Promise<string>((resolve) => {
  finish = (value) => {
    reason ??= value;
    resolve(reason);
  };
});
let usageObserved = false;
let billedSeconds: number | null = null;
let readyAt: number | null = null;
let transcript = '';
let userTranscript = '';
let voice: BrowserVoice | undefined;
const acceptanceComplete = () =>
  taskCompleted &&
  readObserved &&
  agentOutput.includes('731') &&
  /731|sieben/i.test(transcript.slice(completionTranscriptBaseline));
let spoken: Promise<unknown> | undefined;
let checking = false;
/** A matching transcript counts only with audio received after the agent result. */
async function confirmAnswer() {
  if (checking) return;
  checking = true;
  await spoken;
  await voice?.audible(await completionEnergy);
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
  }
  if (event.type === 'transcript') {
    if (event.role === 'assistant') transcript += event.text;
    else userTranscript += event.text;
    if (acceptanceComplete()) void confirmAnswer().catch(() => finish('client_error'));
  }
  if (event.type === 'error') {
    errors.push(event.code);
    finish('provider_error');
  }
});
const deadline = setTimeout(() => finish('deadline'), 60000);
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
    providerClose.done,
    new Promise<void>((resolve) => {
      releaseWait = setTimeout(resolve, 2500);
    }),
  ]);
  clearTimeout(releaseWait);
  const success = reason === 'answer_observed' && providerClose.acknowledged && !errors.length;
  const report = {
    success,
    reason,
    model: newSetup('gpt-live').model,
    voice: runtime.config.values.profile.live.adapters?.['gpt-live']?.voice,
    transport: 'webrtc',
    nativeAgent: '@agentclientprotocol/claude-agent-acp@0.117.1',
    elapsedMs: performance.now() - baseline,
    readyAtMs: readyAt,
    userTranscript,
    assistantTranscript: transcript,
    providerClosedAcknowledged: providerClose.acknowledged,
    usageObserved,
    billedLiveSeconds: billedSeconds,
    estimatedLiveUsd: billedSeconds === null ? null : (billedSeconds * 0.05) / 60,
    actualAgentModel,
    agentOutput,
    readObserved,
    taskCompleted,
    agentCostUsd,
    agentBudgetUsd: 0.9,
    taskStates,
    processes,
    backendCostUsd: null,
    backendCostNote:
      'The Responses delegation model is billed separately. Its cost is not reported by this probe.',
    errors,
  };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  process.exitCode = success ? 0 : 1;
} finally {
  clearTimeout(deadline);
  unsubscribe();
  stopRecords();
  stopPermissions();
  await voice?.close();
  runtime.close();
  native.close();
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  rmSync(root, { recursive: true, force: true });
}
