/** A fresh runtime with a live call, into which the probe speaks or types one turn after another. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import { readUsage, start } from '@ovh/server';
import type { Capture } from './capture';
import type { ReplacementServer } from './catalog';
import type { Utterance } from './cases';
import type { Connect } from './client';
import { boundUsd } from './cost-bound';
import { releaseQuietMs } from './flows';
import { startMcpServer, type Effect } from './mcp-server';
import {
  collectCommandNames,
  collectInput,
  probeProviders,
  providerPorts,
  type ProviderId,
} from './providers';
import { replacementProvider, type Behaviour } from './replacement';
import { skillFile, type ProbeSkill } from './skills';
import type { InputMode } from './speech';
import { record, turn, type Meanwhile, type Runtime, type Timing, type Turn } from './turn';

export type { During, Runtime, Timing, Turn } from './turn';

// Time and calls bound what one turn can cost.
export const liveTiming: Timing = {
  readyMs: 20000,
  pauseMs: 1500,
  maxMs: 40000,
  quietMs: releaseQuietMs,
  maxCalls: 8,
};
export const replacementTiming: Timing = {
  readyMs: 5000,
  pauseMs: 0,
  maxMs: 5000,
  quietMs: 250,
  maxCalls: 8,
};

export interface CallRequest {
  provider: ProviderId;
  secret(): string | undefined;
  connect: Connect;
  timing: Timing;
  input: InputMode;
  /** The recording of a request, for spoken input. */
  recording(utterance: Utterance): Int16Array;
  maxCostUsd: number;
  replacement?: Behaviour;
  /** A voice of the provider instead of the probe's usual one, spoken in `language`. */
  voice?: string;
  language?: 'de' | 'en';
  /** Compares another model with the one of a new setup. */
  model?: string;
  /** The speech eagerness of GPT-Live 1.2 instead of the provider's default. */
  speechEagerness?: string;
  /** The replacement also sends audio, to a page that records what it receives. */
  media?: boolean;
  /** Receives every request that reaches a replacement MCP server. */
  requests?: string[];
}
export interface CallRecord {
  /** The live model of the call. */
  model: string;
  turns: Turn[];
  effects: Effect[];
  /** Every tool name that the provider was offered during the call. */
  offered: string[];
  /** The input tokens of the first step or response, null when the provider reported none. */
  inputTokens: number | null;
  errors: string[];
  knownUsd: number;
  costComplete: boolean;
  /** The most the call can have cost. Absent when an open amount has no limit. */
  boundUsd?: number;
  /** What the usage ledger of the run holds behind the cost fields. */
  usage: object[];
}

/** Gemini takes a speech code with a region only. */
const speechLanguages = { de: 'de-DE', en: 'en-US' } as const;

/**
 * The profile that setup writes, with all tools of OVH and two agents that do nothing. Approvals
 * stay at their default, so no command or file change of a model runs on this machine.
 */
export function profileToml(
  provider: ProviderId,
  maxCostUsd: number,
  maxCallMs: number,
  chosen?: { voice: string; language: 'de' | 'en' },
  model: string = probeProviders[provider].model,
  speechEagerness?: string,
): string {
  const { key, settings } = probeProviders[provider];
  const values = {
    model,
    ...settings,
    ...(chosen && { voice: chosen.voice }),
    ...(speechEagerness && { speechEagerness }),
    maxSessionSeconds: Math.ceil(maxCallMs / 1000) + 15,
    // Zero means unlimited, which the probe never wants.
    ...(maxCostUsd > 0 ? { maxCostUsd } : {}),
  };
  return `config_version=1
[profile]
conversation_titles=false
${chosen ? `language="${speechLanguages[chosen.language]}"\n` : ''}prompt="Have a natural conversation. Reply in the language the user speaks. Answer the user directly, and stay quiet when no one is speaking."
[profile.live]
adapter="${provider}"
[profile.live.adapters.${provider}]
${Object.entries(values)
  .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
  .join('\n')}
[profile.live.adapters.${provider}.secrets]
api_key="env:${key}"
[profile.tools]
search_backend="disabled"
[profile.summary]
enabled = false
[profile.agents.codex]
backend="scripted"
[profile.agents.claude]
backend="scripted"
`;
}

async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No ${what} within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

interface Talk {
  say(utterance: Utterance, meanwhile?: Meanwhile): Promise<Turn>;
  /** Speaks a request that needs no answer, so nothing waits for one. */
  speak(utterance: Utterance): Promise<void>;
  /** The tool names that the provider was offered so far. */
  offered(): string[];
  /** The calls that reached a replacement server so far. */
  reached(): Effect[];
  /** What the page recorded of the call so far. */
  capture(): Promise<Capture | undefined>;
}
export interface CallPlan {
  servers: ReplacementServer[];
  /** Skills in the home of the run. */
  skills?: ProbeSkill[];
  /** The most turns that `talk` takes. The time limit of the call covers all of them. */
  turns: number;
  /** The time zone of the caller's side. */
  zone?: string | undefined;
  /** Switches the canvas preview on, as a setting of the run. */
  preview?: true;
  /** Runs before the call, when the offer can still be extended. */
  prepare?(runtime: Runtime, folder: string): void;
  talk(caller: Talk): Promise<void>;
  /** A provider session was cut off while it answered, so its last report can be missing. */
  cutOff?(): boolean;
}

async function converse(
  request: CallRequest,
  runtime: Runtime,
  plan: CallPlan,
  offered: Set<string>,
  effects: Effect[],
  hear: ((utterance: Utterance) => void) | undefined,
  folder: string,
) {
  const { seen, readiness } = record(runtime);
  const turns: Turn[] = [];
  let client: Awaited<ReturnType<Connect>> | undefined;
  try {
    plan.prepare?.(runtime, folder);
    const connecting = request.connect(runtime.url, undefined, plan.zone);
    client = await within(connecting, request.timing.readyMs, 'call').catch((error: unknown) => {
      // A caller that arrives late is closed, so no browser stays behind.
      void connecting.then((late) => late.close()).catch(() => {});
      throw error;
    });
    await within(readiness, request.timing.readyMs, 'ready provider');
    await Bun.sleep(request.timing.pauseMs);
    await plan.talk({
      offered: () => [...offered].sort(),
      reached: () => [...effects],
      capture: async () => client!.capture?.(),
      async speak(utterance) {
        await client!.speak(request.recording(utterance));
        hear?.(utterance);
      },
      async say(utterance, meanwhile) {
        // A turn that did not finish may still be working, so no further one is paid for.
        if (turns.at(-1)?.finished === false) throw new Error('The last turn did not finish');
        const caller = {
          mode: request.input,
          client: client!,
          recording: request.recording.bind(request),
          ...(hear ? { hear } : {}),
        };
        const spoken = await turn(runtime, seen, caller, utterance, request.timing, meanwhile);
        turns.push(spoken);
        return spoken;
      },
    });
  } catch (error) {
    seen.errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    await client?.close();
    // The provider reports the last usage while the call closes.
    if (!request.replacement) await Bun.sleep(2500);
  }
  return { turns, errors: seen.errors };
}

/** What the cost bound needs and the usage report does not hold. */
function billing(runtime: Runtime) {
  const heard = { usdPerMinute: null as number | null, allowanceUsd: 0 };
  runtime.live.subscribe((event) => {
    if (event.type === 'usage') heard.allowanceUsd += event.limitEstimateUsd ?? 0;
  });
  runtime.store.subscribe((event) => {
    if (event.type === 'provider.opened')
      heard.usdPerMinute = (event.data as { usdPerMinute: number | null }).usdPerMinute;
  });
  return heard;
}

export async function runCall(request: CallRequest, plan: CallPlan): Promise<CallRecord> {
  const root = mkdtempSync(join(tmpdir(), 'ovh-tool-choice-'));
  const effects: Effect[] = [];
  const running: ReturnType<typeof startMcpServer>[] = [];
  const offered = new Set<string>();
  const model = request.model ?? probeProviders[request.provider].model;
  try {
    const home = join(root, 'home');
    const cwd = join(root, 'work');
    mkdirSync(home);
    mkdirSync(cwd);
    writeFileSync(
      join(home, 'config.toml'),
      profileToml(
        request.provider,
        request.maxCostUsd,
        plan.turns * request.timing.maxMs,
        request.voice ? { voice: request.voice, language: request.language ?? 'de' } : undefined,
        model,
        request.speechEagerness,
      ),
    );
    let sources = 'config_version=1\n';
    for (const server of plan.servers) {
      const started = startMcpServer(server, effects, request.requests);
      running.push(started);
      sources += `[servers.${server.name}]\ntransport="http"\nurl="${started.url}"\n`;
    }
    writeFileSync(join(home, 'mcp.toml'), sources);
    if (plan.preview) {
      mkdirSync(join(home, 'state'), { recursive: true });
      writeFileSync(join(home, 'state', 'canvas-preview.toml'), 'enabled = true\n');
    }
    for (const skill of plan.skills ?? []) {
      mkdirSync(join(home, 'skills', skill.name), { recursive: true });
      writeFileSync(join(home, 'skills', skill.name, 'SKILL.md'), skillFile(skill));
    }
    const replacement =
      request.replacement &&
      replacementProvider(request.provider, request.replacement, request.media);
    const launch = { cwd, home, port: 0 };
    let inputTokens: number | null = null;
    const onInput = (tokens: number) => (inputTokens ??= tokens);
    const runtime = start(launch, {
      ...providerPorts(
        request.provider,
        request.secret.bind(request),
        offered,
        replacement,
        onInput,
      ),
      // No program of this machine joins the run.
      hasProgram: () => false,
      agents: {
        backends: new Map([
          [
            'scripted',
            ({ id }) => ({ backend: new FakeAgent(id), connect: () => Promise.resolve() }),
          ],
        ]),
      },
    });
    runtime.live.subscribe((event) => {
      collectCommandNames(event, offered);
      collectInput(event, onInput);
    });
    const billed = billing(runtime);
    // The usage ledger starts with the runtime, so an earlier time would read as incomplete.
    const from = new Date().toISOString();
    let outcome: Awaited<ReturnType<typeof converse>>;
    try {
      const hear = replacement?.hear.bind(replacement);
      outcome = await converse(request, runtime, plan, offered, effects, hear, cwd);
    } finally {
      runtime.close();
    }
    const until = new Date().toISOString();
    const usage = readUsage(launch, { from, until, offset: 0 });
    const { turns, errors } = outcome;
    const atRest =
      !plan.cutOff?.() &&
      !errors.length &&
      turns.length > 0 &&
      turns.every(({ finished, timedOut }) => finished && !timedOut);
    const bound = boundUsd({ usage, until, atRest, ...billed });
    return {
      ...outcome,
      model,
      effects,
      offered: [...offered].sort(),
      inputTokens,
      knownUsd: usage.knownUsd,
      costComplete: usage.complete,
      ...(bound === undefined ? {} : { boundUsd: bound }),
      usage: usage.totals.map(({ source, payer, model, seconds, totalTokens, missing }) => ({
        source,
        payer,
        ...(model ? { model } : {}),
        seconds,
        totalTokens,
        missing,
      })),
    };
  } finally {
    for (const server of running) server.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
