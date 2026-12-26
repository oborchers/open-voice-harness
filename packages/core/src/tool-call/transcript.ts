import { parseId, plainMcpServer, voiceToolName } from '../contracts';
import type {
  Call,
  Record,
  ToolCallData,
  TranscriptAttachment,
  TranscriptInput,
  TranscriptToolEvent,
} from '../contracts';
import { ToolCallData as validCallData } from '../generated/validators.js';
import { taskTitle } from '../backend-contracts';
import { jsonObject } from '../json';

function toolTranscript(toolEvent: TranscriptToolEvent, text = ''): TranscriptInput {
  return { role: 'agent', origin: 'agent', hearing: 'received', text, toolEvent };
}
/** Deleting a text leaves one line in its place. The call adds no second one. */
const deletesText = ({ name, input }: ToolCallData): boolean =>
  name === 'artifact' && jsonObject(input)['action'] === 'delete';

export function callTranscript(
  record: Record,
  previousState?: string,
): TranscriptInput | undefined {
  if (!record.id.startsWith('call_') || previousState === record.state) return;
  const { id, data, state } = record as Call;
  if (!validCallData(data)) return;
  if (deletesText(data)) return;
  const live = data.scope.startsWith('live:');
  const agentTool = live ? undefined : agentCallTool(data);
  if (agentTool) return agentToolFailure(state, data, agentTool);
  const identity = {
    callId: id,
    ...toolIdentity(data),
    ...labels(data),
  };
  if (previousState === undefined && (state === 'requested' || state === 'running'))
    return {
      ...(data.providerGen === undefined ? {} : { providerGen: data.providerGen }),
      ...toolTranscript({
        kind: 'tool_call',
        ...identity,
        state: 'running',
        detail: JSON.stringify(data.input),
      }),
    };
  const outcome = callOutcome(state, data, live, previousState);
  if (!outcome) return;
  return {
    ...toolTranscript({
      kind: 'tool_result',
      ...identity,
      ...outcome,
      ...openedArtifact(data, outcome.state),
    }),
    ...(data.attachments
      ? { attachments: data.attachments as unknown as TranscriptAttachment[] }
      : {}),
  };
}

function labels({ toolRoundId, displayName, skill }: ToolCallData) {
  return {
    ...(toolRoundId ? { toolRoundId } : {}),
    ...(displayName ? { displayName } : {}),
    ...(skill ? { skill } : {}),
  };
}

/** The artifact an `artifact` call opened, so the transcript can offer it again. */
function openedArtifact(
  data: ToolCallData,
  state: TranscriptToolEvent['state'],
): Pick<TranscriptToolEvent, 'artifactId' | 'title'> {
  const input = jsonObject(data.input);
  if (data.name !== 'artifact' || input['action'] !== 'open') return {};
  // Only a completed call carries this tool's own result.
  if (state !== 'completed' || !data.result) return {};
  const result = jsonObject(jsonObject(JSON.parse(data.result.text))['result']);
  const { artifactId } = result;
  const title = result['title'] ?? input['title'];
  if (typeof artifactId !== 'string') return {};
  return {
    artifactId: parseId('art', artifactId),
    ...(typeof title === 'string' ? { title: title.trim() } : {}),
  };
}

function callOutcome(
  state: Call['state'],
  data: ToolCallData,
  live: boolean,
  previousState: string | undefined,
): Pick<TranscriptToolEvent, 'state' | 'detail'> | undefined {
  if (state === 'requested') return;
  if (state === 'waiting_input') return live ? { state: 'input_required' } : undefined;
  if (state === 'running')
    return live && previousState === 'waiting_input' ? { state: 'running' } : undefined;
  return {
    state: state === 'succeeded' ? mcpCallState(data.remoteTask?.state) : state,
    ...(data.result ? { detail: data.result.text } : {}),
  };
}

function mcpCallState(taskState: string | undefined) {
  const open = ['dispatching', 'working', 'input_required'];
  return open.includes(taskState ?? '') ? 'waiting_reply' : 'completed';
}

/** The agent call a failed non-live tool call stands for. A follow-up is an answer to a task. */
function agentCallTool(data: ToolCallData): string | undefined {
  if (data.name === 'agent_submit') return data.name;
  const id = jsonObject(data.input)['id'];
  return data.name === 'answer' && typeof id === 'string' && id.startsWith('task_')
    ? 'agent_steer'
    : undefined;
}

function agentToolFailure(state: Call['state'], data: ToolCallData, tool: string) {
  if (state !== 'failed' && state !== 'denied' && state !== 'cancelled' && state !== 'unknown')
    return;
  const { agent, prompt } = jsonObject(data.input);
  return toolTranscript({
    kind: 'agent_call',
    tool,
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
