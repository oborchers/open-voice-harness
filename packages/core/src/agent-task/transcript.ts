import { parseId } from '../contracts';
import type {
  Task,
  TranscriptAttachment,
  TranscriptInput,
  TranscriptToolEvent,
} from '../contracts';

function toolTranscript(toolEvent: TranscriptToolEvent, text = ''): TranscriptInput {
  return { role: 'agent', origin: 'agent', hearing: 'received', text, toolEvent };
}
export function agentCallTranscript(
  task: Pick<Task, 'id' | 'data'>,
  tool: 'agent_submit' | 'agent_steer',
  detail: string,
  voiceCallId?: string,
): TranscriptInput {
  const { agent, title, executionRoute, workingFolder } = task.data;
  return {
    ...toolTranscript({
      kind: 'agent_call',
      source: agent,
      title,
      ...(executionRoute ? { executionRoute } : {}),
      ...(workingFolder ? { workingFolder } : {}),
      tool,
      ...(voiceCallId ? { callId: parseId('call', voiceCallId) } : {}),
      state: tool === 'agent_submit' ? 'running' : 'completed',
      detail,
    }),
    taskId: task.id,
  };
}

export function agentTranscript(task: Task, previousState?: string): TranscriptInput | undefined {
  const source = task.data.agent;
  if (previousState === task.state) return;
  const { state } = task;
  if (state !== 'completed' && state !== 'failed' && state !== 'cancelled' && state !== 'unknown')
    return;
  const output = task.data['output'];
  const error = task.data['startError'];
  const errorText = typeof error === 'string' ? error : '';
  const text =
    typeof output === 'string' && output.trim() ? output : errorText || agentStatusText(state);
  return {
    ...toolTranscript(
      {
        kind: 'agent_result',
        source,
        tool: 'agent_submit',
        title: task.data.title,
        ...(task.data.executionRoute ? { executionRoute: task.data.executionRoute } : {}),
        ...(task.data.workingFolder ? { workingFolder: task.data.workingFolder } : {}),
        state,
        ...(errorText && errorText !== text ? { detail: errorText } : {}),
      },
      text,
    ),
    hearing: 'uncertain',
    taskId: task.id,
    ...(task.data.resultAttachments
      ? { attachments: task.data.resultAttachments as unknown as TranscriptAttachment[] }
      : {}),
  };
}

function agentStatusText(state: 'completed' | 'failed' | 'cancelled' | 'unknown'): string {
  if (state === 'unknown') return 'Agent task outcome could not be verified.';
  return `Agent task ${state}.`;
}
