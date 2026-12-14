import { plainMcpServer, voiceToolName } from './contracts';
import type {
  Call,
  Record,
  Task,
  ToolCallData,
  TranscriptInput,
  TranscriptToolEvent,
} from './contracts';
import { ToolCallData as validCallData } from './generated/validators.js';
import { taskTitle } from './backend-contracts';
import { jsonObject } from './messages';

export function toolTranscript(toolEvent: TranscriptToolEvent, text = ''): TranscriptInput {
  return { role: 'agent', origin: 'agent', hearing: 'received', text, toolEvent };
}
export function agentCallTranscript(
  task: Pick<Task, 'id' | 'data'>,
  tool: 'agent_submit' | 'agent_steer',
  detail: string,
): TranscriptInput {
  const { agent, title } = task.data;
  return {
    ...toolTranscript({
      kind: 'agent_call',
      source: agent,
      title,
      tool,
      state: tool === 'agent_submit' ? 'running' : 'completed',
      detail,
    }),
    taskId: task.id,
  };
}

export function callTranscript(
  record: Record,
  previousState?: string,
): TranscriptInput | undefined {
  if (!record.id.startsWith('call_') || previousState === record.state) return;
  const { id, data, state } = record as Call;
  if (!validCallData(data) || state === 'waiting_input') return;
  if (data.name === 'agent_submit' || data.name === 'agent_steer')
    return agentToolFailure(state, data);
  const identity = toolIdentity(data);
  if (state === 'requested' || state === 'running') {
    if (previousState !== undefined) return;
    return toolTranscript({
      kind: 'tool_call',
      callId: id,
      ...identity,
      state: 'running',
      detail: JSON.stringify(data.input),
    });
  }
  return toolTranscript({
    kind: 'tool_result',
    callId: id,
    ...identity,
    state: state === 'succeeded' ? mcpCallState(data.remoteTask?.state) : state,
    ...(data.result ? { detail: data.result.text } : {}),
  });
}

function mcpCallState(taskState: string | undefined) {
  return taskState === 'working' || taskState === 'input_required' ? 'waiting_reply' : 'completed';
}

function agentToolFailure(state: Call['state'], data: ToolCallData) {
  if (state !== 'failed' && state !== 'denied' && state !== 'cancelled' && state !== 'unknown')
    return;
  const { agent, prompt } = jsonObject(data.input);
  return toolTranscript({
    kind: 'agent_call',
    tool: data.name,
    state,
    ...(typeof agent === 'string' ? { source: agent } : {}),
    ...(typeof prompt === 'string' ? { title: taskTitle(prompt, '') } : {}),
    ...(data.result ? { detail: data.result.text } : {}),
  });
}

function toolIdentity(data: ToolCallData): { source: string; tool: string } {
  if (data.remoteTask) return { source: data.remoteTask.server, tool: data.remoteTask.tool };
  const name = voiceToolName(data.name, data.input);
  const source = data.source ?? data.result?.source;
  const route = /^mcp:([^/]+)\/(.+)$/.exec(source ?? '');
  if (route) return { source: route[1]!, tool: route[2]! };
  const server = plainMcpServer(name);
  return server
    ? { source: server, tool: name.slice(server.length + 2) }
    : { source: 'Runtime', tool: name };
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
        state,
        ...(errorText && errorText !== text ? { detail: errorText } : {}),
      },
      text,
    ),
    hearing: 'uncertain',
    taskId: task.id,
  };
}

function agentStatusText(state: 'completed' | 'failed' | 'cancelled' | 'unknown'): string {
  if (state === 'unknown') return 'Agent task outcome could not be verified.';
  return `Agent task ${state}.`;
}
