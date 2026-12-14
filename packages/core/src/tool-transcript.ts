import { plainMcpServer, voiceToolName } from './contracts';
import type { Call, Record, Task, TranscriptInput, TranscriptToolEvent } from './contracts';
import { ToolCallData as validCallData } from './generated/validators.js';

export function toolTranscript(toolEvent: TranscriptToolEvent, text = ''): TranscriptInput {
  return { role: 'agent', origin: 'agent', hearing: 'received', text, toolEvent };
}

export function callTranscript(
  record: Record,
  previousState?: string,
): TranscriptInput | undefined {
  if (!record.id.startsWith('call_') || previousState === record.state) return;
  const { data, state } = record as Call;
  if (!validCallData(data) || state === 'waiting_input') return;
  const identity = data.remoteTask
    ? { source: data.remoteTask.server, tool: data.remoteTask.tool }
    : toolIdentity(voiceToolName(data.name, data.input), data.source ?? data.result?.source);
  if (state === 'requested' || state === 'running') {
    if (previousState !== undefined) return;
    return toolTranscript({
      kind: 'tool_call',
      ...identity,
      state: 'running',
      detail: JSON.stringify(data.input),
    });
  }
  return toolTranscript({
    kind: 'tool_result',
    ...identity,
    state: state === 'succeeded' ? 'completed' : state,
    ...(data.result ? { detail: data.result.text } : {}),
  });
}

function toolIdentity(name: string, source?: string): { source?: string; tool: string } {
  const route = /^mcp:([^/]+)\/(.+)$/.exec(source ?? '');
  if (route) return { source: route[1]!, tool: route[2]! };
  const server = plainMcpServer(name);
  return server
    ? { source: server, tool: name.slice(server.length + 2) }
    : { source: 'Runtime', tool: name };
}

export function agentTranscript(task: Task, previousState?: string): TranscriptInput | undefined {
  const source = task.data.agent;
  if (!previousState && task.state === 'starting')
    return {
      ...toolTranscript({
        kind: 'agent_call',
        source,
        tool: 'agent_submit',
        state: 'running',
        detail: task.data.title,
      }),
      taskId: task.id,
    };
  if (previousState === task.state) return;
  const { state } = task;
  if (state !== 'completed' && state !== 'failed' && state !== 'cancelled' && state !== 'unknown')
    return;
  const output = task.data['output'];
  const error = task.data['startError'];
  const text = typeof output === 'string' ? output : '';
  return {
    ...toolTranscript(
      {
        kind: 'agent_result',
        source,
        tool: 'agent_submit',
        state,
        ...(typeof error === 'string' ? { detail: error } : {}),
      },
      text,
    ),
    hearing: 'uncertain',
    taskId: task.id,
  };
}
