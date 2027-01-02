/** One request into a running call, typed or spoken, and the wait for its outcome. */
import { conversationId } from '@ovh/core';
import type { SessionId, TypedMessage } from '@ovh/core/contracts';
import type { start } from '@ovh/server';
import { gptProviderEvents } from '../../../packages/live/src/provider-events';
import type { Utterance } from './cases';
import type { Connect } from './client';
import type { ObservedCall } from './evaluate';
import type { InputMode } from './speech';

export type Runtime = ReturnType<typeof start>;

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

export interface Turn {
  calls: ObservedCall[];
  answer: string;
  /** What the provider understood of the spoken request. Empty for a typed one. */
  heard: string;
  /** Handoffs from the voice model to the reasoning model that began. Only GPT-Live has them. */
  handoffs: number;
  finished: boolean;
  /** When the request ended, on the clock of the run. */
  askedAt?: number;
  /** Set when the time limit ended the turn, perhaps while the model was still answering. */
  timedOut?: true;
  /** From the end of the request to the last words of the answer. */
  answerMs: number | null;
  /**
   * From the end of the request to the first words and to the first handoff that began, so their
   * difference tells how long an announced handoff took. Negative before the request ended.
   */
  spokeMs: number | null;
  handoffMs: number | null;
}

/** Enough of an error to name its reason in a report. */
const errorChars = 300;

/** How the requests of a run reach the call. */
export interface Caller {
  mode: InputMode;
  client: Awaited<ReturnType<Connect>>;
  recording(utterance: Utterance): Int16Array;
  /** Tells the replacement provider what was said, because it cannot listen. */
  hear?(utterance: Utterance): void;
}

/** What a caller may do while the answer to a request is running. */
export interface During {
  /** What the model said of the answer so far. */
  said(): string;
  /** Speaks into the running answer. */
  speak(utterance: Utterance): Promise<void>;
  /** The network is gone for this long, media connections included. */
  drop(ms: number): Promise<void>;
}
export type Meanwhile = (during: During) => Promise<void>;

interface Recording {
  calls: Map<string, ObservedCall>;
  open: Set<string>;
  errors: string[];
  answer: string;
  heard: string;
  listening: boolean;
  /** The first words and the first handoff of the turn. */
  spokeAt: number;
  handedAt: number;
  answeredAt: number;
  workedAt: number;
  session: SessionId | undefined;
  /** Announced handoffs, and those whose reasoning response has started. */
  handoffs: Set<string>;
  responding: Set<string>;
}

export function record(runtime: Runtime) {
  const seen: Recording = {
    calls: new Map(),
    open: new Set(),
    errors: [],
    answer: '',
    heard: '',
    listening: false,
    spokeAt: 0,
    handedAt: 0,
    answeredAt: 0,
    workedAt: 0,
    session: undefined,
    handoffs: new Set(),
    responding: new Set(),
  };
  let ready!: () => void;
  const readiness = new Promise<void>((resolve) => (ready = resolve));
  runtime.store.subscribe((event) => {
    seen.session = event.sessionId;
    if (!event.type.startsWith('tool.')) return;
    const data = event.data as { id: string; name: string; input?: unknown; error?: string };
    seen.workedAt = performance.now();
    if (event.type === 'tool.requested') {
      seen.calls.set(data.id, { name: data.name, input: data.input });
      seen.open.add(data.id);
    } else if (event.type !== 'tool.running') {
      const call = seen.calls.get(data.id);
      if (call) {
        call.status = event.type.slice('tool.'.length);
        if (data.error !== undefined) call.error = data.error.slice(0, errorChars);
      }
      seen.open.delete(data.id);
    }
  });
  runtime.live.subscribe((event) => {
    if (event.type === 'ready') ready();
    if (event.type === 'error') seen.errors.push(event.providerMessage ?? event.message);
    if (event.type === 'providerEvent' && event.delegationId) {
      // Every step of a handoff restarts the quiet time.
      seen.workedAt = performance.now();
      seen.handoffs.add(event.delegationId);
      if (event.eventType === gptProviderEvents.delegationCreated)
        seen.handedAt ||= performance.now();
      else seen.responding.add(event.delegationId);
    }
    // Not `outputActivity`: GPT-Live can send audio without a pause, silence included, so its
    // captions tell when it has stopped speaking.
    if (event.type !== 'transcript' || !seen.listening) return;
    if (event.role === 'user') seen.heard += event.text;
    else {
      seen.answer += event.text;
      seen.answeredAt = performance.now();
      seen.spokeAt ||= seen.answeredAt;
    }
  });
  return { seen, readiness };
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
  },
  now: number,
  quietMs: number,
): boolean {
  if (!state.spoken || state.busy) return false;
  const quiet = now - Math.max(state.answeredAt, state.workedAt);
  return quiet >= (state.answeredAt >= state.workedAt ? quietMs : 2 * quietMs);
}

/** A handoff that was announced has no response yet, so the adapter does not show it as work. */
const handingOff = ({ handoffs, responding }: Recording) =>
  [...handoffs].some((id) => !responding.has(id));

async function answered(
  runtime: Runtime,
  seen: Recording,
  timing: Timing,
  known: number,
  silent: boolean | 'may',
) {
  const deadline = performance.now() + timing.maxMs;
  for (;;) {
    if (seen.calls.size - known > timing.maxCalls) return false;
    const state = {
      spoken: silent === 'may' || seen.answer !== '' || (silent && seen.calls.size > known),
      busy: Boolean(
        seen.open.size ||
        handingOff(seen) ||
        runtime.live.delegatedWork ||
        runtime.live.immediateWork,
      ),
      answeredAt: seen.answeredAt,
      workedAt: seen.workedAt,
    };
    if (settled(state, performance.now(), timing.quietMs)) return true;
    // An answer that is there at the deadline is scored for what it says.
    if (performance.now() >= deadline) return state.spoken && !state.busy;
    await Bun.sleep(25);
  }
}

const during = (seen: Recording, caller: Caller): During => ({
  said: () => seen.answer,
  async speak(utterance) {
    await caller.client.speak(caller.recording(utterance));
    caller.hear?.(utterance);
  },
  async drop(ms) {
    if (!caller.client.drop) throw new Error('This caller cannot lose its connection');
    await caller.client.drop(ms);
  },
});

async function type(runtime: Runtime, session: SessionId, { prompt: text, zone }: Utterance) {
  const path = `/v1/conversations/${conversationId(session)}/messages`;
  const response = await fetch(new URL(path, runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ text, ...(zone ? { timeZone: zone } : {}) }),
  });
  if (!response.ok) throw new Error(`The request was refused with HTTP ${response.status}`);
  return ((await response.json()) as TypedMessage).id;
}

/** Returns the typed message, when there is one to look up for an error. */
async function send(runtime: Runtime, seen: Recording, caller: Caller, utterance: Utterance) {
  if (caller.mode === 'typed') return type(runtime, seen.session!, utterance);
  await caller.client.speak(caller.recording(utterance));
  caller.hear?.(utterance);
  return undefined;
}

export async function turn(
  runtime: Runtime,
  seen: Recording,
  caller: Caller,
  utterance: Utterance,
  timing: Timing,
  meanwhile?: Meanwhile,
): Promise<Turn> {
  const known = seen.calls.size;
  const handed = seen.handoffs.size;
  seen.answer = '';
  seen.heard = '';
  seen.spokeAt = 0;
  seen.handedAt = 0;
  seen.answeredAt = 0;
  seen.listening = true;
  const id = await send(runtime, seen, caller, utterance);
  const asked = performance.now();
  // Where no words are due, the quiet counts from the request on.
  if (utterance.mayBeSilent) seen.workedAt = asked;
  if (meanwhile) {
    await meanwhile(during(seen, caller));
    // What happened meanwhile counts as work, so the silence after it does not end the turn.
    seen.workedAt = performance.now();
  }
  const waiting = meanwhile ? performance.now() : asked;
  const silent = utterance.mayBeSilent ? 'may' : utterance.silent === true;
  const finished = await answered(runtime, seen, timing, known, silent);
  const timedOut = performance.now() - waiting >= timing.maxMs;
  const message = id && runtime.store.typed.get(id);
  if (message && message.error) seen.errors.push(message.error);
  const since = (at: number) => (at ? Math.round(at - asked) : null);
  return {
    spokeMs: since(seen.spokeAt),
    handoffMs: since(seen.handedAt),
    calls: [...seen.calls.values()].slice(known),
    answer: seen.answer.trim(),
    heard: seen.heard.trim(),
    handoffs: seen.handoffs.size - handed,
    finished,
    askedAt: asked,
    ...(timedOut ? { timedOut } : {}),
    answerMs: seen.answeredAt ? Math.max(0, Math.round(seen.answeredAt - asked)) : null,
  };
}
