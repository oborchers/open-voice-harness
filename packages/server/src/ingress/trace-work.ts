import type { Task, TypedMessage } from '@ovh/core/contracts';
import { fields, stage, type Evidence, type Fields, type Stage } from './trace-stage';
import type { Subject } from './trace-links';

type Call = NonNullable<Subject['call']>;
type Observation = { time: string; reason?: unknown; delivery?: unknown };
const unfinished = ['requested', 'running', 'waiting_input'];
const failedStates = ['failed', 'denied', 'cancelled'];

/** The path of one tool call up to its stored result. */
export function callStages(call: Call, evidence: Evidence): Stage[] {
  const known = evidence.history(call.id).length > 0;
  const stages = [
    stage('requested', 'requested', 'confirmed', {
      time: evidence.history(call.id)[0]?.time,
    }),
    ...approval(call, evidence),
  ];
  const start = started(call, evidence, known);
  stages.push(start);
  if (start.status === 'failed') return stages;
  stages.push(...dispatch(call, evidence));
  if (call.data.remoteTask) stages.push(...remoteTask(call, evidence));
  else stages.push(result(call, evidence));
  return stages;
}

function approval(call: Call, evidence: Evidence): Stage[] {
  const asked = evidence.since(call.id, ({ state }) => state === 'waiting_input');
  if (!asked) return [];
  const label = 'approval';
  if (call.state === 'waiting_input')
    return [stage('approval', label, 'open', { time: asked, detail: 'waiting for the user' })];
  if (call.state === 'denied' || call.state === 'cancelled')
    return [stage('approval', label, 'failed', { time: asked, detail: call.state })];
  return [stage('approval', label, 'confirmed', { time: asked, detail: 'asked and answered' })];
}

function started(call: Call, evidence: Evidence, known: boolean): Stage {
  const time = evidence.time('tool.running', call.id);
  const label = 'started';
  if (time) return stage('started', label, 'confirmed', { time });
  if (unfinished.includes(call.state)) return stage('started', label, 'open');
  if (known && failedStates.includes(call.state))
    return stage('started', label, 'failed', { detail: `${call.state} before it ran` });
  if (call.state === 'succeeded' || call.data.remoteTask)
    return stage('started', label, 'confirmed');
  return stage('started', label, 'no evidence');
}

/** What the MCP client observed about the request that left this computer. */
function dispatch(call: Call, evidence: Evidence): Stage[] {
  const seen: Observation[] = evidence
    .all('mcp.observation', 'callId', call.id)
    .map((event) => ({ ...fields(event.data), time: event.time }))
    .filter(({ phase }: Fields) => phase === 'call');
  if (!seen.length) return [];
  const at = (reason: string) => seen.find((data) => data.reason === reason)?.time;
  const left = at('dispatch_started');
  const sent = 'dispatch to the MCP server started';
  const answered = at('response_received');
  // A refusal after the start proves that the request never arrived.
  const refused = answered ? undefined : seen.find(({ delivery }) => delivery === 'not_sent');
  if (!left || refused)
    return [stage('sent', sent, 'failed', { time: refused?.time, detail: 'not sent' })];
  const stages = [stage('sent', sent, 'confirmed', { time: left })];
  const label = 'MCP server responded';
  const lost = seen.find((data) => data.delivery === 'unknown' && data.time !== left);
  if (answered) stages.push(stage('response', label, 'confirmed', { time: answered }));
  else if (lost)
    stages.push(
      stage('response', label, 'no evidence', {
        time: lost.time,
        detail: `response lost: ${String(lost.reason)}`,
      }),
    );
  else
    stages.push(stage('response', label, unfinished.includes(call.state) ? 'open' : 'no evidence'));
  return stages;
}

/** A server that answered with a task handle finishes the work later. */
function remoteTask(call: Call, evidence: Evidence): Stage[] {
  const task = call.data.remoteTask!;
  const at = (match: (remote: { [key: string]: unknown }) => boolean) =>
    evidence.since(call.id, (record) => match(fields(fields(record.data)['remoteTask'])));
  const kept = keptPolls(call);
  const accepted = at((remote) => typeof remote['taskId'] === 'string') ?? kept.changedAt;
  const stages = [
    task.taskId
      ? stage('accepted', 'server accepted a task', 'confirmed', { time: accepted })
      : stage('accepted', 'server accepted a task', 'open'),
  ];
  const time = at((remote) => remote['state'] === task.state) ?? kept.changedAt;
  const status = remoteStatus[task.state];
  stages.push(
    stage('finished', 'server finished the task', status, {
      ...(status === 'open'
        ? { since: accepted, answered: taskPolls(call, evidence)?.last }
        : { time }),
      ...(task.state === 'completed' ? {} : { detail: task.state.replace('_', ' ') }),
    }),
  );
  if (status !== 'open')
    stages.push(
      task.result === undefined
        ? stage('result', 'result stored', 'no evidence')
        : stage('result', 'result stored', 'confirmed', { time }),
    );
  return stages;
}

/** Poll facts that a task keeps on its record, where unchanged polls leave no event. */
function keptPolls(call: Call): { polls?: number; lastAnsweredAt?: string; changedAt?: string } {
  const { polls, lastAnsweredAt, changedAt } = fields(call.data.remoteTask);
  return {
    ...(typeof polls === 'number' ? { polls } : {}),
    ...(typeof lastAnsweredAt === 'string' ? { lastAnsweredAt } : {}),
    ...(typeof changedAt === 'string' ? { changedAt } : {}),
  };
}

/**
 * Answered status polls of a remote task: from its record, or else from the observations that
 * the client records with diagnostic context.
 */
export function taskPolls(call: Call, evidence: Evidence) {
  const { polls, lastAnsweredAt } = keptPolls(call);
  if (polls && lastAnsweredAt) return { count: polls, last: lastAnsweredAt };
  const answered = evidence.all('mcp.observation', 'callId', call.id).filter((event) => {
    const { phase, reason } = fields(event.data);
    return phase === 'task' && reason === 'response_received';
  });
  if (!answered.length) return;
  return { count: answered.length, first: answered[0]!.time, last: answered.at(-1)!.time };
}

const remoteStatus = {
  dispatching: 'open',
  working: 'open',
  input_required: 'open',
  completed: 'confirmed',
  failed: 'failed',
  cancelled: 'failed',
  expired: 'failed',
  unknown: 'no evidence',
} as const;

function result(call: Call, evidence: Evidence): Stage {
  const label = call.data.name === 'agent_submit' ? 'submission answered' : 'result stored';
  if (unfinished.includes(call.state)) return stage('result', label, 'open');
  const ended = ['succeeded', 'failed', 'denied', 'cancelled', 'unknown', 'timeout'];
  const time = [...ended, 'unavailable', 'needs auth']
    .map((state) => evidence.time(`tool.${state}`, call.id))
    .find(Boolean);
  if (call.state === 'succeeded') return stage('result', label, 'confirmed', { time });
  if (call.state === 'unknown')
    return stage('result', label, 'no evidence', { time, detail: 'outcome unknown' });
  return stage('result', label, 'failed', { time, detail: call.state });
}

/** The path of one Agent task from its submission to the agent's outcome. */
export function taskStages(task: Task, evidence: Evidence): Stage[] {
  const created = task.data['createdAt'];
  const time = typeof created === 'string' ? created : undefined;
  return [
    stage('submitted', 'task submitted', 'confirmed', { time, detail: task.id }),
    agentStarted(task, evidence, time),
    ...followedUp(task),
    agentFinished(task, time),
  ];
}

const followUpStatus = {
  sending: ['open', 'sent, no answer yet'],
  accepted: ['confirmed', 'accepted by the agent'],
  rejected: ['failed', 'not accepted'],
  unknown: ['no evidence', 'outcome unknown'],
} as const;

/** When text was added and what became of it, never the text. No follow-up holds up its task. */
function followedUp(task: Task): Stage[] {
  return (task.data.followUps ?? []).map(({ time, outcome }) => {
    const [status, detail] = followUpStatus[outcome];
    return stage('followUp', 'follow-up', status, { time, detail, settled: true });
  });
}

function agentStarted(task: Task, evidence: Evidence, since: string | undefined): Stage {
  const label = 'agent started';
  const time = evidence.since(
    task.id,
    (record) => fields(record.data)['startState'] === 'confirmed',
  );
  if (time || task.data['backendSessionId'])
    return stage('agentStarted', label, 'confirmed', { time });
  if (task.data.mailbox) return sessionStart(task, since);
  if (task.data['startError']) return stage('agentStarted', label, 'failed');
  if (task.state === 'starting' || task.state === 'queued')
    return stage('agentStarted', label, 'open', { since, detail: task.state });
  return stage('agentStarted', label, 'no evidence', { detail: 'the agent did not confirm' });
}

/** A task that no session took yet has no start to miss: it waits, or its wait ended. */
function sessionStart(task: Task, since: string | undefined): Stage {
  const label = 'agent started';
  if (task.state === 'queued')
    return stage('agentStarted', label, 'open', { since, detail: 'waits for a session' });
  const detail =
    task.state === 'cancelled'
      ? 'cancelled before a session took it'
      : 'no session took it in time';
  return stage('agentStarted', label, 'failed', { detail });
}

function agentFinished(task: Task, since: string | undefined): Stage {
  const label = 'agent finished';
  const finished = task.data.finishedAt;
  const time = typeof finished === 'string' ? finished : undefined;
  if (task.state === 'completed') return stage('agentFinished', label, 'confirmed', { time });
  if (task.state === 'failed' || task.state === 'cancelled')
    return stage('agentFinished', label, 'failed', { time, detail: task.state });
  if (task.state === 'unknown')
    return stage('agentFinished', label, 'no evidence', { detail: 'outcome unknown' });
  return stage('agentFinished', label, 'open', {
    since,
    detail: task.state.replaceAll('_', ' '),
  });
}

export function replyStage(typed: TypedMessage, evidence: Evidence): Stage {
  const label = 'text reply completed';
  const detail = typed.id;
  if (typed.state === 'completed') return stage('reply', label, 'confirmed', { detail });
  if (typed.state === 'failed' || typed.state === 'interrupted') {
    const [failure] = evidence.all('conversation.reply_failed', 'id', typed.id).slice(-1);
    const { errorClass, step } = fields(failure?.data);
    const cause = failure ? `, ${String(errorClass)} in the ${String(step)} step` : '';
    return stage('reply', label, 'failed', {
      time: failure?.time,
      detail: `${detail} ${typed.state}${cause}`,
    });
  }
  if (typed.state === 'delivered')
    return stage('reply', 'typed words accepted by the call', 'confirmed', { detail });
  return stage('reply', label, 'open', { detail: `${detail} ${typed.state}` });
}
