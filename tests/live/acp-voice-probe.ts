import { agentLaunchEnvironment } from '@ovh/live';
/** Explicit, single paid probe. Never run by the normal check. No automatic retries. */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { decodeAudio, encodeAudio } from '@ovh/core/contracts';
import { gptSockets } from './transport';
import { observeProviderClose } from './provider-close';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';
import type { AgentProcess, JsonValue } from '@ovh/core/contracts';
import type { AudioWelcome, LiveEvent } from '@ovh/core/contracts';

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
  .replace('transport = "webrtc"', 'transport = "websocket"')
  .replace(
    'backend_prompt = "',
    'backend_prompt = "Nutze für Dateiaufträge ausschließlich agent_submit mit agent claude. Der Auftrag betrifft probe.txt. Frage nach dem Ergebnis mit agent_result und fasse es vorlesbar zusammen. ',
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
const providerClose = observeProviderClose(gptSockets('OPENAI_API_KEY'));
const runtime = start(
  { cwd, home, port: 0 },
  { agents: { processes: constrained }, liveSockets: providerClose.sockets },
);
let taskCompleted = false;
let agentOutput = '';
let completionAudioBaseline = 0;
const stopRecords = runtime.store.subscribe((event) => {
  if (event.type !== 'record.changed') return;
  const record = event.data as { id?: string; state?: string; data?: { output?: string } };
  if (record.id?.startsWith('task_')) taskStates.push(record.state ?? 'unknown');
  if (record.id?.startsWith('task_') && record.state === 'completed') {
    taskCompleted = true;
    agentOutput = record.data?.output ?? '';
    completionAudioBaseline = voicedSamples;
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
let samplesReceived = 0;
let voicedSamples = 0;
let firstOutputAt: number | null = null;
let lastVoicedInputAt: number | null = null;
const errors: string[] = [];
const unsubscribe = runtime.live.subscribe((event) => {
  if (event.type === 'ready') readyAt = performance.now() - baseline;
  if (event.type === 'usage') {
    usageObserved = true;
    billedSeconds = event.seconds ?? null;
  }
  if (event.type === 'transcript') {
    if (event.role === 'assistant') transcript += event.text;
    else userTranscript += event.text;
  }
  if (event.type === 'error') {
    errors.push(event.code);
    finish('provider_error');
  }
});
const socket = new WebSocket(runtime.url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
socket.binaryType = 'arraybuffer';
let welcome: AudioWelcome | undefined;
let interval: ReturnType<typeof setInterval> | undefined;
let inputPosition = 0;
let sentPosition = 0;
let segment = 0;
let inputSpeaking = false;
const acceptanceComplete = () =>
  taskCompleted &&
  readObserved &&
  agentOutput.includes('731') &&
  /731|sieben/i.test(transcript) &&
  voicedSamples > completionAudioBaseline &&
  inputPosition >= input.length;
socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', version: 1 }));
socket.onerror = () => finish('client_error');
socket.onclose = () => finish('client_closed');
socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
  try {
    if (typeof data === 'string') {
      const event = JSON.parse(data) as AudioWelcome | LiveEvent;
      if (event.type === 'welcome') welcome = event;
      if (event.type === 'error') {
        errors.push(event.code);
        finish('relay_error');
      }
      if (event.type === 'ready' && !interval)
        interval = setInterval(() => {
          if (!welcome || reason || socket.readyState !== WebSocket.OPEN) return;
          const samples = new Int16Array(480);
          const source = input.subarray(inputPosition, inputPosition + 480);
          samples.set(source);
          inputPosition += source.length;
          if (samples.some((sample) => Math.abs(sample) > 327))
            lastVoicedInputAt = performance.now() - baseline;
          const speaking =
            lastVoicedInputAt !== null && performance.now() - baseline - lastVoicedInputAt < 300;
          if (speaking !== inputSpeaking) {
            inputSpeaking = speaking;
            socket.send(
              JSON.stringify({
                type: 'activity',
                clientGen: welcome.clientGen,
                providerGen: welcome.providerGen,
                playbackEpoch: welcome.playbackEpoch,
                speaking,
                probability: speaking ? 1 : 0,
                time: performance.now(),
              }),
            );
          }
          socket.send(
            encodeAudio({
              header: {
                version: 1,
                clientGen: welcome.clientGen,
                providerGen: welcome.providerGen,
                playbackEpoch: welcome.playbackEpoch,
                segment: segment++,
                position: sentPosition,
                sampleRate: 24000,
                samples: 480,
              },
              samples,
            }),
          );
          sentPosition += samples.length;
          if (acceptanceComplete()) finish('answer_observed');
        }, 20);
    } else if (welcome) {
      const packet = decodeAudio(new Uint8Array(data));
      samplesReceived += packet.samples.length;
      const audible = packet.samples.filter((sample) => Math.abs(sample) > 327).length;
      voicedSamples += audible;
      if (audible && firstOutputAt === null) firstOutputAt = performance.now() - baseline;
      // This driver has no player. It reports no rendered content and never claims heard.
      socket.send(
        JSON.stringify({
          type: 'receipt',
          progress: {
            clientGen: welcome.clientGen,
            providerGen: welcome.providerGen,
            playbackEpoch: welcome.playbackEpoch,
            segment: packet.header.segment,
            received: samplesReceived,
            rendered: 0,
            discarded: 0,
            missing: 0,
            concealed: 0,
            state: 'suspended',
            status: 'uncertain',
            evidence: {
              attribution: 'unknown',
              endConfirmed: false,
              deviceKnown: false,
              uninterrupted: false,
            },
          },
        }),
      );
      if (acceptanceComplete()) finish('answer_observed');
    }
  } catch {
    finish('invalid_probe_event');
  }
};
const deadline = setTimeout(() => finish('deadline'), 60000);
const interrupt = () => finish('signal');
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  await finished;
  clearInterval(interval);
  clearTimeout(deadline);
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'finish' }));
  socket.close();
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
    model: 'gpt-live-1.1',
    voice: 'nuri',
    transport: 'websocket',
    nativeAgent: '@agentclientprotocol/claude-agent-acp@0.117.1',
    elapsedMs: performance.now() - baseline,
    readyAtMs: readyAt,
    userTranscript,
    assistantTranscript: transcript,
    samplesReceived,
    voicedSamples,
    samplesRendered: 0,
    receiptStatus: 'uncertain',
    firstNonSilentOutputMs: firstOutputAt,
    lastNonSilentInputMs: lastVoicedInputAt,
    serverPathLatencyMs:
      firstOutputAt !== null && lastVoicedInputAt !== null
        ? firstOutputAt - lastVoicedInputAt
        : null,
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
  clearInterval(interval);
  clearTimeout(deadline);
  unsubscribe();
  stopRecords();
  stopPermissions();
  socket.close();
  runtime.close();
  native.close();
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  rmSync(root, { recursive: true, force: true });
}
