/** One scored run: one request into a fresh call, everything it did. */
import { catalogNames, replacementServers } from './catalog';
import type { ProbeCase } from './cases';
import { evaluate, type Observation, type Verdict } from './evaluate';
import { probeProviders, type ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest } from './session';

export interface RunRequest extends CallRequest {
  probe: ProbeCase;
}
export interface RunResult extends Verdict, Observation, Omit<CallRecord, 'turns' | 'usage'> {
  provider: ProviderId;
  model: string;
  case: string;
  answerMs: number | null;
  usage?: object[];
}

export async function runOnce(request: RunRequest): Promise<RunResult> {
  const { turns, ...call } = await runCall(request, {
    servers: replacementServers,
    turns: 1,
    async talk(caller) {
      await caller.say(request.probe.prompt);
    },
  });
  const spoken = turns[0] ?? { calls: [], answer: '', finished: false, answerMs: null };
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
    ...call,
    ...evaluate(request.probe, observation, catalogNames),
    ...observation,
    answerMs: spoken.answerMs,
  };
}
