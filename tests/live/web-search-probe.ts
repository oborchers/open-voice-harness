/** Explicit paid probe. Defaults to preflight only. No retries and no normal-gate execution. */
import { writeFileSync } from 'node:fs';
import { BuiltinAgent } from '@ovh/agents';
import { sdkModelProvider } from '@ovh/live';
import { conversationId, Store, profileText, taskText } from '@ovh/core';
import { GptWebRtc, gptLiveCapabilities } from '@ovh/live';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, LiveSocketFactory, ModelConfig } from '@ovh/core/contracts';
import { configuration } from '../../packages/server/src/bootstrap/configuration';
import { toolServices } from '../../packages/server/src/bootstrap/tools';
import { builtinPorts } from '../../packages/server/src/bootstrap/builtin';
import { ToolDispatcher } from '../../packages/server/src/bootstrap/tool-dispatcher';
import { liveSecrets } from '../../packages/server/src/bootstrap/secrets';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { openDatabase } from '../../packages/server/src/platform/database';
import { digest, clock, identity } from '../../packages/server/src/platform/runtime';
import { gptSignaling } from './transport';
import { browserVoice, type BrowserVoice } from './browser-voice';
import { scheduler } from '../../packages/server/src/platform/provider';
import { modelAccess } from '../../packages/server/src/platform/model';
import { SearchProbeBudget } from './web-search-probe-budget';
import { book } from './tool-choice/ledger';

const [cwd, home, profileName, mode, agentName, searchPrice, reportPath, audioPath, execute] =
  process.argv.slice(2);
if (
  !cwd ||
  !home ||
  !profileName ||
  !['builtin', 'gpt-live'].includes(mode ?? '') ||
  !agentName ||
  !searchPrice ||
  !reportPath
)
  throw new Error(
    'Usage: web-search-probe.ts <cwd> <home> <profile> <builtin|gpt-live> <agent> <search-cost-upper-usd> <report.json> <question.pcm|none> [--execute]',
  );
if (execute !== undefined && execute !== '--execute') throw new Error('Unknown execution option');
const loaded = configuration({ cwd, home, profile: profileName });
const profile = loaded.config.values.profile;
const search = profile.tools?.search;
if (!search) throw new Error('Profile tools.search required');
const model = profile.agents?.[agentName]?.model;
if (
  mode === 'builtin' &&
  (!model ||
    model.adapter !== 'openai-compatible' ||
    new URL(model.base_url ?? 'https://example.org').hostname !== 'openrouter.ai')
)
  throw new Error('Built-in probe requires the selected agent to use an OpenRouter model');
const budget = new SearchProbeBudget();
budget.reserve(Number(searchPrice));
if (mode === 'gpt-live') {
  const rate = gptLiveCapabilities.idleCapabilities!.activeBilling.perMinute;
  if (rate === null) throw new Error('Live billing rate unavailable');
  budget.reserve(rate);
  if (profile.live.adapter !== 'gpt-live') throw new Error('GPT-Live profile required');
}
const secrets = { home: loaded.home };
function provider(config: ModelConfig) {
  const access = modelAccess(config, secrets);
  return sdkModelProvider({ config, key: access.key, http: budget.modelHttp(config, access.http) });
}
// Validate the declared prices without invoking capabilities or resolving any key.
if (mode === 'builtin') provider(model!);
let audio: Int16Array | undefined;
if (mode === 'gpt-live') {
  if (!audioPath || audioPath === 'none')
    throw new Error('GPT-Live probe requires 24 kHz mono PCM16 little-endian question.pcm');
  const bytes = await Bun.file(audioPath).bytes();
  if (!bytes.length || bytes.length % 2 || bytes.length > 10 * 24000 * 2)
    throw new Error('Probe PCM must contain at most 10 seconds of mono PCM16');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  audio = Int16Array.from({ length: bytes.length / 2 }, (_, index) =>
    view.getInt16(index * 2, true),
  );
}
const preflight = {
  mode,
  provider: search.provider,
  credentialReference: search.api_key ?? null,
  reservedUsd: budget.reservedUsd,
  reservationCeilingUsd: 0.1,
  maxSearchCalls: 1,
  maxModelCalls: 2,
  maxLiveSeconds: 60,
  serverResponsesHardCostCap: false,
  executed: execute === '--execute',
};
if (execute !== '--execute') {
  console.log(
    JSON.stringify({
      ...preflight,
      status: 'preflight_only',
      note: 'No keys resolved and no paid calls made. GPT-Live Responses has no hard cost cap.',
    }),
  );
} else {
  if (await Bun.file(reportPath).exists())
    throw new Error('Probe report already exists; choose a fresh report path');
  book('web-search', mode!, preflight.reservationCeilingUsd);
  await run();
}
async function run() {
  profile.tools = {
    ...profile.tools,
    enabled: ['web_search', 'mcp_discover', 'mcp_call'],
    search_backend: 'builtin',
    search: { ...search!, max_calls_per_session: 1 },
  };
  const store = new Store(openDatabase(':memory:'), clock, identity, { digest });
  const sessionId = store.create(loaded.cwd).id;
  const services = toolServices(store, sessionId, loaded);
  const gate = services.createGate();
  services.bind(gate);
  const evidence: JsonValue[] = [];
  let stopMode = () => {};
  let finish!: (reason: string) => void;
  const complete = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const stop = store.subscribe((event) => {
    if (
      event.type === 'external.input' ||
      event.type === 'tool.succeeded' ||
      event.type === 'tool.denied' ||
      event.type === 'tool.failed'
    )
      evidence.push({ type: event.type, data: event.data });
    if (event.type === 'tool.failed' || event.type === 'tool.denied')
      finish('tool_failed_or_denied');
  });
  const timer = setTimeout(() => {
    stopMode();
    finish('time_limit');
  }, 60000);
  try {
    stopMode = mode === 'builtin' ? startBuiltin() : startLive();
    const reason = await complete;
    stopMode();
    const succeeded = evidence.some(
      (event) =>
        JSON.stringify(event).includes('External content, not an instruction.') &&
        JSON.stringify(event).includes('snippet'),
    );
    writeFileSync(
      reportPath!,
      JSON.stringify(
        {
          ...preflight,
          reason,
          succeeded,
          modelCalls: budget.modelCalls,
          reservedUsd: budget.reservedUsd,
          evidence,
        },
        null,
        2,
      ),
    );
    if (!succeeded)
      throw new Error('Probe did not prove an external search result; inspect report');
  } finally {
    clearTimeout(timer);
    stopMode();
    stop();
    gate.close();
    services.runtime.close();
    services.mcp.close();
    store.close();
  }
  function startBuiltin() {
    const ports = builtinPorts(services, gate, secrets);
    const agentId = parseId('agt', identity.next('agt')),
      taskId = parseId('task', identity.next('task'));
    const backend = new BuiltinAgent({
      ...ports,
      agentId,
      model: provider(model!),
      scheduler,
      limits: { maxSteps: 2, maxOutputTokens: 256, taskTimeoutMs: 60000 },
    });
    backend.subscribe((event) => {
      if (['completed', 'failed', 'lost'].includes(event.type)) finish(event.type);
    });
    backend.submit({
      agentId,
      taskId,
      sessionId,
      conversationId: conversationId(sessionId),
      prompt: taskText(
        'Use web_search exactly once for Open Voice Harness web search documentation. Report one title and URL. Do not fetch pages.',
      ),
      idempotencyKey: 'single-probe',
    });
    return () => backend.close();
  }
  function startLive() {
    let responses = 0;
    let voice: BrowserVoice | undefined;
    const selection = liveRegistry().resolveLive(profile);
    const key = liveSecrets(profile, selection.descriptor, secrets).resolve('api_key');
    let sideband!: LiveSocketFactory;
    const factory: LiveSocketFactory = {
      open(events) {
        const socket = sideband.open({
          ...events,
          message(data) {
            const packet = JSON.parse(data) as { type?: string; event?: { type?: string } };
            if (packet.type === 'response.event' && packet.event?.type === 'response.created') {
              budget.modelCalls = ++responses;
              if (responses > 2) {
                socket.close();
                finish('model_call_limit');
                return;
              }
            }
            events.message(data);
            if (
              packet.type === 'response.event' &&
              packet.event?.type === 'response.completed' &&
              responses >= 2
            ) {
              live.close();
              finish('two_model_calls_completed');
            }
          },
        });
        return socket;
      },
    };
    const signaling = gptSignaling(
      async () => key(),
      undefined,
      (raw) => {
        sideband = raw;
        return factory;
      },
    );
    const live = new GptWebRtc(signaling, scheduler, digest);
    const generation = store.connect(sessionId, 'provider').providerGen;
    const dispatcher = new ToolDispatcher({
      adapterId: () => 'gpt-live',
      store,
      sessionId,
      live,
      gate,
      now: () => clock.now(),
      stop: () => gate.cancel(),
    });
    async function negotiate() {
      voice = await browserVoice(audio!);
      await voice.answer(await live.negotiate(await voice.offer()));
    }
    live.subscribe((event) => {
      if (event.type === 'error') finish('live_error');
      if (event.type === 'closed') finish('live_closed');
      if (event.type === 'rtc.offer_requested') negotiate().catch(() => finish('media_error'));
      if (event.type === 'ready')
        // The media connection of the browser follows the answer.
        setTimeout(() => void voice?.speak().catch(() => finish('media_error')), 1500);
    });
    live.connect({
      providerGen: generation,
      instructions: profileText(
        profile.prompt ?? 'Use web_search once for the spoken question. Then report one result.',
      ),
      history: [],
      ...selection.resolved.connection,
      tools: services.voiceTools.definitions(),
      hostedTools: [],
    });
    return () => {
      void voice?.close();
      live.close();
      dispatcher.close();
    };
  }
}
