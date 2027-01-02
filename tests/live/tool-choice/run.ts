/** One scored run: one request into a fresh call, everything it did. */
import { catalogNames, replacementServers, workingServers } from './catalog';
import { runDecide } from './decide';
import { heardName, type ProbeCase } from './cases';
import { evaluate, reading, type Observation, type Verdict } from './evaluate';
import { seedPast } from './past';
import type { Effect } from './mcp-server';
import type { ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest } from './session';
import { probeSkills } from './skills';
import type { InputMode } from './speech';

export interface RunRequest extends CallRequest {
  probe: ProbeCase;
}
export interface RunResult extends Verdict, Observation, Omit<CallRecord, 'turns' | 'usage'> {
  provider: ProviderId;
  model: string;
  case: string;
  input: InputMode;
  /** What the provider understood of the spoken request. */
  heard: string;
  /** Handoffs to the reasoning model. */
  handoffs: number;
  answerMs: number | null;
  spokeMs: number | null;
  handoffMs: number | null;
  usage?: object[];
  /** Decide cases: from the end of the request to the decision on screen and to the stored answer. */
  viewMs?: number | null;
  sentMs?: number | null;
  /** Decide cases: every answer that the run stored. */
  stored?: object[];
  /** Decide cases: what the turn before the scored one said and called. */
  openingAnswer?: string;
  openingCalls?: object[];
}

/**
 * Only what follows the opening is scored. It counts as opened when its own turn sent exactly that
 * one request, so a model that sends it only later does not pass.
 */
export function sinceOpening(first: Effect[], all: Effect[]) {
  // Looking around, as for the list of sessions, sends nothing.
  const [sent, ...more] = first.filter(({ tool }) => !reading.test(tool));
  const opened =
    sent !== undefined &&
    !more.length &&
    sent.tool === 'desk__ask_session' &&
    heardName(sent.input['session']) === 'codexreview';
  return { opened, effects: all.slice(first.length) };
}

export async function runOnce(request: RunRequest): Promise<RunResult> {
  if (request.probe.kind === 'decide') return runDecide(request);
  const { opening, past } = request.probe;
  let first: Effect[] = [];
  const { turns, ...call } = await runCall(request, {
    servers: opening ? workingServers : replacementServers,
    ...(request.probe.kind === 'skill' ? { skills: probeSkills } : {}),
    turns: opening ? 2 : 1,
    zone: request.probe.zone,
    ...(past ? { prepare: (runtime, folder) => seedPast(runtime, folder, past) } : {}),
    async talk(caller) {
      if (opening) {
        await caller.say(opening);
        first = caller.reached();
      }
      await caller.say(request.probe);
    },
  });
  const none = {
    calls: [],
    answer: '',
    heard: '',
    handoffs: 0,
    finished: false,
    answerMs: null,
    spokeMs: null,
    handoffMs: null,
  };
  const spoken = turns[opening ? 1 : 0] ?? none;
  const observation: Observation = {
    calls: spoken.calls,
    effects: call.effects,
    ...(opening ? sinceOpening(first, call.effects) : {}),
    offered: call.offered,
    answer: spoken.answer,
    finished: spoken.finished,
  };
  return {
    provider: request.provider,
    case: request.probe.id,
    input: request.input,
    heard: spoken.heard,
    handoffs: spoken.handoffs,
    ...call,
    ...evaluate(request.probe, observation, catalogNames),
    ...observation,
    answerMs: spoken.answerMs,
    spokeMs: spoken.spokeMs,
    handoffMs: spoken.handoffMs,
  };
}
