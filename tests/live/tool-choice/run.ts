/** One scored run: one request into a fresh call, everything it did. */
import { catalogNames, replacementServers } from './catalog';
import type { ProbeCase } from './cases';
import { evaluate, type Observation, type Verdict } from './evaluate';
import { probeProviders, type ProviderId } from './providers';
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
}

export async function runOnce(request: RunRequest): Promise<RunResult> {
  const { turns, ...call } = await runCall(request, {
    servers: replacementServers,
    ...(request.probe.kind === 'skill' ? { skills: probeSkills } : {}),
    turns: 1,
    zone: request.probe.zone,
    async talk(caller) {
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
  const spoken = turns[0] ?? none;
  const observation: Observation = {
    calls: spoken.calls,
    effects: call.effects,
    offered: call.offered,
    answer: spoken.answer,
    finished: spoken.finished,
  };
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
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
