/** A fresh runtime with a live call, into which the probe types one turn after another. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import { conversationId } from '@ovh/core';
import type { SessionId, TypedMessage } from '@ovh/core/contracts';
import { readUsage, start } from '@ovh/server';
import type { ReplacementServer } from './catalog';
import type { Connect } from './client';
import type { ObservedCall } from './evaluate';
import { startMcpServer, type Effect } from './mcp-server';
import { probeProviders, providerPorts, type ProviderId } from './providers';
import { replacementProvider, type Behaviour } from './replacement';

export interface Timing {
  readyMs: number;
  /** Settling after readiness, so the request does not talk over the call start. */
  pauseMs: number;
  maxMs: number;
  /** Silence without open work after which the answer counts as complete. */
  quietMs: number;
  /** Tool calls after which a turn is given up, so a looping model costs little. */
  maxCalls: number;
}
// Time and calls bound what one turn can cost.
export const liveTiming: Timing = {
  readyMs: 20000,
  pauseMs: 1500,
  maxMs: 40000,
  quietMs: 6000,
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
  maxCostUsd: number;
  replacement?: Behaviour;
  /** Receives every request that reaches a replacement MCP server. */
  requests?: string[];
}
export type Runtime = ReturnType<typeof start>;

export interface Turn {
  calls: ObservedCall[];
  answer: string;
  finished: boolean;
  answerMs: number | null;
}
export interface CallRecord {
  turns: Turn[];
  effects: Effect[];
  /** Every tool name that the provider was offered during the call. */
  offered: string[];
  errors: string[];
  knownUsd: number;
  costComplete: boolean;
  /** What the usage ledger of the run holds behind the two cost fields. */
  usage: object[];
}

/**
 * The profile that setup writes, with all tools of OVH and two agents that do nothing. Approvals
 * stay at their default, so no command or file change of a model runs on this machine.
 */
export function profileToml(provider: ProviderId, maxCostUsd: number, maxCallMs: number): string {
  const { model, key, settings } = probeProviders[provider];
  const values = {
    model,
    ...settings,
    maxSessionSeconds: Math.ceil(maxCallMs / 1000) + 15,
    // Zero means unlimited, which the probe never wants.
    ...(maxCostUsd > 0 ? { maxCostUsd } : {}),
  };
  return `config_version=1
[profile]
prompt="Have a natural conversation. Reply in the language the user speaks. Answer the user directly, and stay quiet when no one is speaking."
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
adapter="none"
[profile.agents.codex]
backend="scripted"
[profile.agents.claude]
backend="scripted"
`;
}

interface Recording {
  calls: Map<string, ObservedCall>;
  open: Set<string>;
  errors: string[];
  answer: string;
  listening: boolean;
  answeredAt: number;
  workedAt: number;
  /** When answer audio last passed the server. A WebRTC call carries none through it. */
  heardAt: number;
  session: SessionId | undefined;
}

function record(runtime: Runtime) {
  const seen: Recording = {
    calls: new Map(),
    open: new Set(),
    errors: [],
    answer: '',
    listening: false,
    answeredAt: 0,
    workedAt: 0,
    heardAt: 0,
    session: undefined,
  };
  let ready!: () => void;
  const readiness = new Promise<void>((resolve) => (ready = resolve));
  runtime.store.subscribe((event) => {
    seen.session = event.sessionId;
    if (!event.type.startsWith('tool.')) return;
    const data = event.data as { id: string; name: string; input?: unknown };
    seen.workedAt = performance.now();
    if (event.type === 'tool.requested') {
      seen.calls.set(data.id, { name: data.name, input: data.input });
      seen.open.add(data.id);
    } else if (event.type !== 'tool.running') {
      const call = seen.calls.get(data.id);
      if (call) call.status = event.type.slice('tool.'.length);
      seen.open.delete(data.id);
    }
  });
  runtime.live.subscribe((event) => {
    if (event.type === 'ready') ready();
    if (event.type === 'error') seen.errors.push(event.providerMessage ?? event.message);
    if (event.type === 'audio') seen.heardAt = performance.now();
    if (event.type === 'transcript' && event.role === 'assistant' && seen.listening) {
      seen.answer += event.text;
      seen.answeredAt = performance.now();
    }
  });
  return { seen, readiness };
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

async function type(runtime: Runtime, session: SessionId, text: string) {
  const path = `/v1/conversations/${conversationId(session)}/messages`;
  const response = await fetch(new URL(path, runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ text }),
  });
  if (!response.ok) throw new Error(`The request was refused with HTTP ${response.status}`);
  return ((await response.json()) as TypedMessage).id;
}

/**
 * Nothing is left to do, the assistant has spoken and it has been quiet. A model can give its whole
 * answer while the tool still runs, so speech from before the last tool counts after a longer quiet.
 */
export function settled(
  state: {
    spoken: boolean;
    busy: boolean;
    answeredAt: number;
    workedAt: number;
    heardAt: number;
  },
  now: number,
  quietMs: number,
): boolean {
  if (!state.spoken || state.busy) return false;
  const quiet = now - Math.max(state.answeredAt, state.workedAt, state.heardAt);
  return quiet >= (state.answeredAt >= state.workedAt ? quietMs : 2 * quietMs);
}

async function answered(runtime: Runtime, seen: Recording, timing: Timing, known: number) {
  const deadline = performance.now() + timing.maxMs;
  for (;;) {
    if (seen.calls.size - known > timing.maxCalls) return false;
    const state = {
      spoken: seen.answer !== '',
      busy: Boolean(seen.open.size || runtime.live.delegatedWork || runtime.live.immediateWork),
      answeredAt: seen.answeredAt,
      workedAt: seen.workedAt,
      heardAt: seen.heardAt,
    };
    if (settled(state, performance.now(), timing.quietMs)) return true;
    // An answer that is there at the deadline is scored for what it says.
    if (performance.now() >= deadline) return state.spoken && !state.busy;
    await Bun.sleep(25);
  }
}

async function turn(runtime: Runtime, seen: Recording, text: string, timing: Timing) {
  const known = seen.calls.size;
  seen.answer = '';
  seen.answeredAt = 0;
  seen.listening = true;
  const asked = performance.now();
  const id = await type(runtime, seen.session!, text);
  const finished = await answered(runtime, seen, timing, known);
  const message = runtime.store.typed.get(id);
  if (message?.error) seen.errors.push(message.error);
  return {
    calls: [...seen.calls.values()].slice(known),
    answer: seen.answer.trim(),
    finished,
    answerMs: seen.answeredAt ? Math.round(seen.answeredAt - asked) : null,
  };
}

interface Caller {
  say(text: string): Promise<Turn>;
  /** The tool names that the provider was offered so far. */
  offered(): string[];
}
export interface CallPlan {
  servers: ReplacementServer[];
  /** The most turns that `talk` takes. The time limit of the call covers all of them. */
  turns: number;
  /** Runs before the call, when the offer can still be extended. */
  prepare?(runtime: Runtime): void;
  talk(caller: Caller): Promise<void>;
}

async function converse(
  request: CallRequest,
  runtime: Runtime,
  plan: CallPlan,
  offered: Set<string>,
) {
  const { seen, readiness } = record(runtime);
  const turns: Turn[] = [];
  let client: Awaited<ReturnType<Connect>> | undefined;
  try {
    plan.prepare?.(runtime);
    const connecting = request.connect(runtime.url);
    client = await within(connecting, request.timing.readyMs, 'call').catch((error: unknown) => {
      // A caller that arrives late is closed, so no browser stays behind.
      void connecting.then((late) => late.close()).catch(() => {});
      throw error;
    });
    await within(readiness, request.timing.readyMs, 'ready provider');
    await Bun.sleep(request.timing.pauseMs);
    await plan.talk({
      offered: () => [...offered].sort(),
      async say(text) {
        // A turn that did not finish may still be working, so no further one is paid for.
        if (turns.at(-1)?.finished === false) throw new Error('The last turn did not finish');
        const spoken = await turn(runtime, seen, text, request.timing);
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

export async function runCall(request: CallRequest, plan: CallPlan): Promise<CallRecord> {
  const root = mkdtempSync(join(tmpdir(), 'ovh-tool-choice-'));
  const effects: Effect[] = [];
  const running: ReturnType<typeof startMcpServer>[] = [];
  const offered = new Set<string>();
  try {
    const home = join(root, 'home');
    const cwd = join(root, 'work');
    mkdirSync(home);
    mkdirSync(cwd);
    writeFileSync(
      join(home, 'config.toml'),
      profileToml(request.provider, request.maxCostUsd, plan.turns * request.timing.maxMs),
    );
    let sources = 'config_version=1\n';
    for (const server of plan.servers) {
      const started = startMcpServer(server, effects, request.requests);
      running.push(started);
      sources += `[servers.${server.name}]\ntransport="http"\nurl="${started.url}"\n`;
    }
    writeFileSync(join(home, 'mcp.toml'), sources);
    const replacement =
      request.replacement && replacementProvider(request.provider, request.replacement);
    const launch = { cwd, home, port: 0 };
    const runtime = start(launch, {
      ...providerPorts(request.provider, request.secret.bind(request), offered, replacement),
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
    // The usage ledger starts with the runtime, so an earlier time would read as incomplete.
    const from = new Date().toISOString();
    let outcome: Awaited<ReturnType<typeof converse>>;
    try {
      outcome = await converse(request, runtime, plan, offered);
    } finally {
      runtime.close();
    }
    const usage = readUsage(launch, { from, until: new Date().toISOString(), offset: 0 });
    return {
      ...outcome,
      effects,
      offered: [...offered].sort(),
      knownUsd: usage.knownUsd,
      costComplete: usage.complete,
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
