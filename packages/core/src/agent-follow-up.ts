import type { AgentBackend, AgentId, AgentResult, Task, TaskId, TaskText } from './contracts';
import type { AgentTranscriptPort } from './agent-task-ports';
import { agentCallTranscript } from './agent-transcript';

type SteerTarget = { id: AgentId; backend: AgentBackend };

export function steeringBackend(
  task: Task,
  observed: Task['state'],
  target: SteerTarget | undefined,
): AgentBackend | string {
  if (observed === 'unknown' || task.state === 'unknown') return 'Task status is unknown';
  const active = ['running', 'waiting_input'];
  if (!active.includes(observed) || !active.includes(task.state)) return 'Task is not running';
  if (!target?.backend.capabilities.steer) return 'Steering unavailable for this agent';
  if (task.data['agentId'] !== target.id || task.data['backendGen'] !== target.backend.backendGen)
    return 'Steering unavailable for this task connection';
  return target.backend;
}

export async function forwardFollowUp(
  ports: {
    task(id: TaskId): Task;
    status(id: TaskId): Promise<AgentResult>;
    target(task: Task): SteerTarget | undefined;
    store: AgentTranscriptPort;
  },
  taskId: TaskId,
  prompt: TaskText,
  voiceCallId?: string,
): Promise<void> {
  const before = ports.task(taskId);
  const initial = steeringBackend(before, before.state, ports.target(before));
  if (typeof initial === 'string') throw new Error(initial);
  const observed = await ports.status(taskId).catch(() => {
    throw new Error('Task status is unknown');
  });
  const task = ports.task(taskId);
  const backend = steeringBackend(task, observed.state, ports.target(task));
  if (typeof backend === 'string') throw new Error(backend);
  await backend.steer(taskId, prompt);
  ports.store.transcript(
    task.sessionId,
    agentCallTranscript(task, 'agent_steer', prompt, voiceCallId),
  );
}
