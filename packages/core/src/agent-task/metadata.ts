import type { AgentTaskCollaborationPort } from './ports';
import { activityData } from './presentation';
import { choiceFields } from './model-choice';
import type {
  AgentActivity,
  AgentBackend,
  AgentEvent,
  AgentResult,
  SessionId,
  BuiltinUsage,
  Fetched,
  JsonValue,
  Task,
} from '../contracts';
function taskMetadata(value: Task['data']) {
  return {
    ...(value.topic ? { topic: value.topic } : {}),
    ...(value.followUps ? { followUps: value.followUps.map((entry) => ({ ...entry })) } : {}),
    ...(value.workingFolder ? { workingFolder: value.workingFolder } : {}),
    ...(typeof value['taskGeneration'] === 'number'
      ? { taskGeneration: value['taskGeneration'] }
      : {}),
    ...(value.rejectionCode ? { rejectionCode: value.rejectionCode } : {}),
    ...(value.rejectionMessage ? { rejectionMessage: value.rejectionMessage } : {}),
    ...choiceFields(value),
  };
}

function usageData(value: Task['data']): { usage?: BuiltinUsage } {
  const usage = value['usage'];
  return usage ? { usage: structuredClone(usage) as unknown as BuiltinUsage } : {};
}

export function usageFields(value: { usage?: BuiltinUsage }): {
  usage?: { [key: string]: JsonValue };
} {
  return value.usage ? { usage: { ...value.usage } } : {};
}

export function eventState(event: AgentEvent): Task['state'] {
  const states = {
    queued: 'queued',
    starting: 'starting',
    lost: 'unknown',
    request: 'waiting_input',
    progress: event.state ?? 'running',
    failed: 'failed',
    completed: event.state ?? 'completed',
  } as const;
  return states[event.type];
}

export function terminal(state: Task['state']): boolean {
  return ['completed', 'failed', 'cancelled'].includes(state);
}
export function usesStoredResult(
  state: Task['state'],
  recovery: AgentBackend['capabilities']['recovery'],
): boolean {
  return ['queued', 'starting'].includes(state) || (state === 'unknown' && recovery === 'lost');
}
export function protectedState(current: Task['state'], observed: Task['state']): Task['state'] {
  if (terminal(observed) || observed === 'unknown') return observed;
  if (current === 'cancel_requested') return current;
  if (
    current === 'waiting_input' &&
    ['queued', 'accepted', 'starting', 'running'].includes(observed)
  )
    return current;
  return observed;
}

export function freshness(state: Task['state']): AgentActivity['freshness'] {
  return state === 'unknown' ? 'unknown' : terminal(state) ? 'historical' : 'current';
}
export function observedState(task: Task, observed: Task['state']): Task['state'] {
  if (observed !== 'running' || task.data['backendSessionId']) return observed;
  return task.state === 'running' ? 'accepted' : task.state;
}

export function startLoss(task: Task, event: AgentEvent): boolean {
  return ['lost', 'failed'].includes(event.type) && task.state === 'starting';
}

export function taskNotice(
  event: AgentEvent,
  source: string,
  { silenceNotice = '', queuedNotice = '' }: { silenceNotice?: string; queuedNotice?: string },
) {
  return {
    silenceMs: event.silenceMs ?? null,
    silenceNotice:
      event.silenceMs === undefined
        ? ''
        : silenceNotice
            .replaceAll('{agent}', source)
            .replaceAll('{minutes}', String(event.silenceMs / 60_000)),
    queuedNotice: event.type === 'queued' ? queuedNotice : '',
    noticePending:
      event.type === 'queued' ||
      event.silenceMs !== undefined ||
      !['progress', 'request', 'starting', 'queued'].includes(event.type),
  };
}

/**
 * Text before a new tool call is finished interim text. Text behind the last one may be the final
 * answer. A question or a silence notice makes everything written so far old news.
 */
export function interimMarks(task: Task, event: AgentEvent) {
  const written = asText(task.data['output']);
  const activity = task.data['activity'] as unknown as AgentActivity | undefined;
  const known = new Set(activity?.toolCalls.map((call) => call.toolCallId));
  // A tool of a subagent can start while the final answer is being written.
  const began = event.activity?.toolCalls.some(
    (call) => !call.nested && !known.has(call.toolCallId),
  );
  const voided = event.type === 'request' || event.silenceMs !== undefined;
  return {
    ...(began ? { outputSettled: written.length } : {}),
    ...(voided ? { outputVoided: (event.output ?? written).length } : {}),
  };
}

function silence(value: JsonValue | undefined): { silenceMs?: number } {
  return typeof value === 'number' ? { silenceMs: value } : {};
}

function asText(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : '';
}

function taskResult(task: Task) {
  return {
    taskId: task.id,
    state: task.state,
    agent: task.data.agent,
    title: task.data.title,
    executionRoute: task.data.executionRoute ?? 'unknown',
    output: asText(task.data['output']),
    ...taskMetadata(task.data),
    ...usageData(task.data),
  };
}
export function storedTaskResult(task: Task, queuedNotice?: string) {
  return {
    ...taskResult(task),
    ...(task.state === 'queued'
      ? {
          statusNotice: task.data.mailbox
            ? asText(task.data['queuedNotice'])
            : (queuedNotice ?? ''),
        }
      : {}),
    ...silence(task.data['silenceMs']),
    ...activityData({ activity: task.data['activity'] }),
  };
}
export function closedTaskResult(task: Task) {
  const finished = terminal(task.state);
  return {
    ...taskResult(task),
    state: finished ? task.state : ('unknown' as const),
    ...activityData({ activity: task.data['activity'] }, finished ? 'historical' : 'unknown'),
  };
}

export function markModelTaskResult(
  read: Pick<AgentTaskCollaborationPort, 'modelResultRead'>,
  sessionId: SessionId,
  result: AgentResult,
  fetched?: Fetched,
): void {
  if (!terminal(result.state) && result.state !== 'unknown') return;
  const ref = read.modelResultRead(sessionId, result.taskId);
  if (ref) fetched?.('agent_result', [ref]);
}
