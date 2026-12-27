import { InputError } from '../contracts';
import type {
  AgentBackend,
  AgentId,
  AgentResult,
  SessionId,
  Task,
  TaskId,
  TaskText,
} from '../contracts';
import { terminal } from './metadata';
import type { AgentTaskStorePort } from './ports';
import { agentCallTranscript } from './transcript';

type SteerTarget = { id: AgentId; backend: AgentBackend };
type Outcome = NonNullable<Task['data']['followUps']>[number]['outcome'];
type FollowUpPorts = {
  task(id: TaskId): Task;
  status(id: TaskId): Promise<AgentResult>;
  target(task: Task): SteerTarget | undefined;
  store: Pick<AgentTaskStorePort, 'transcript' | 'putRecord'>;
  now(): string;
  closed(): boolean;
};

export function steeringBackend(
  task: Task,
  observed: Task['state'],
  target: SteerTarget | undefined,
): AgentBackend | string {
  if (observed === 'unknown' || task.state === 'unknown') return 'Task status is unknown';
  const active = ['running', 'waiting_input'];
  if (!active.includes(observed) || !active.includes(task.state)) return 'Task is not running';
  const takes = target?.backend.steerable?.(task.id) ?? target?.backend.capabilities.steer;
  if (!target || !takes) return 'Steering unavailable for this agent';
  if (task.data['agentId'] !== target.id || task.data['backendGen'] !== target.backend.backendGen)
    return 'Steering unavailable for this task connection';
  return target.backend;
}

/**
 * After a restart nothing answers a sent follow-up any more. A task can end before its follow-up is
 * answered, so this reads every task, also the ended ones.
 */
export function settleUnanswered(
  store: Pick<AgentTaskStorePort, 'taskPage' | 'putRecord'>,
  sessionId: SessionId,
): void {
  for (const task of store.taskPage(sessionId, Number.MAX_SAFE_INTEGER, 0).tasks) {
    const sent = task.data.followUps;
    if (!sent?.some(({ outcome }) => outcome === 'sending')) continue;
    const followUps = sent.map((entry) =>
      entry.outcome === 'sending' ? { ...entry, outcome: 'unknown' as const } : entry,
    );
    store.putRecord({ ...task, data: { ...task.data, followUps } });
  }
}

/** Stored before anything is sent, so no follow-up is lost. The result records its outcome. */
function record(ports: FollowUpPorts, taskId: TaskId, text: string) {
  const put = (change: (entries: NonNullable<Task['data']['followUps']>) => void) => {
    const task = ports.task(taskId);
    const followUps = [...(task.data.followUps ?? [])];
    change(followUps);
    ports.store.putRecord({ ...task, data: { ...task.data, followUps } });
    return followUps.length - 1;
  };
  const index = put((entries) => entries.push({ time: ports.now(), outcome: 'sending', text }));
  return (outcome: Outcome) => {
    if (ports.closed()) return;
    put((entries) => (entries[index] = { ...entries[index]!, outcome }));
  };
}

async function steerTarget(ports: FollowUpPorts, taskId: TaskId): Promise<AgentBackend> {
  const before = ports.task(taskId);
  const initial = steeringBackend(before, before.state, ports.target(before));
  if (typeof initial === 'string') throw new InputError(initial);
  const observed = await ports.status(taskId).catch(() => {
    throw new InputError('Task status is unknown');
  });
  const task = ports.task(taskId);
  const backend = steeringBackend(task, observed.state, ports.target(task));
  if (typeof backend === 'string') throw new InputError(backend);
  return backend;
}

function refusal(task: Task, cause: InputError): InputError {
  const reason = terminal(task.state)
    ? 'the task has already finished. The addition needs a new task; none was started'
    : cause.message;
  return new InputError(`Follow-up not accepted: ${reason}.`, { cause });
}

export async function forwardFollowUp(
  ports: FollowUpPorts,
  taskId: TaskId,
  prompt: TaskText,
  voiceCallId?: string,
): Promise<void> {
  const settle = record(ports, taskId, prompt);
  try {
    const backend = await steerTarget(ports, taskId);
    await backend.steer(taskId, prompt);
  } catch (error) {
    if (error instanceof InputError) {
      settle('rejected');
      throw refusal(ports.task(taskId), error);
    }
    settle('unknown');
    throw new Error(
      'Follow-up outcome unknown: it may or may not have reached the agent. Do not send it again.',
      { cause: error },
    );
  }
  settle('accepted');
  ports.store.transcript(
    ports.task(taskId).sessionId,
    agentCallTranscript(ports.task(taskId), 'agent_steer', prompt, voiceCallId),
  );
}
