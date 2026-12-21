import { InputError, parseId, textPage } from '@ovh/core/contracts';
import type {
  AgentResult,
  ConversationUpdatesInput,
  InboxReadInput,
  JsonValue,
  PendingInput,
  StatusInput,
  TaskId,
  ToolExecutionContext,
} from '@ovh/core/contracts';
import { object } from './rpc';
import type { AgentToolService } from './tools';

/** Ports behind `status`. Each is absent when its source is not configured. */
export interface StatusPorts {
  agents: AgentToolService;
  pending?: () => PendingInput[];
  updates?: (input: ConversationUpdatesInput) => JsonValue;
  inbox?: { read(input: InboxReadInput, context?: ToolExecutionContext): JsonValue };
  mcp?: { open(offset: number): JsonValue; read(id: string, offset: number): JsonValue };
}

const inboxViews = {
  open: 'recap',
  unread: 'recap',
  history: 'history',
  notices: 'shared_notices',
  notice_history: 'notice_history',
} as const;

/** One read for everything the model can ask about, routed by what the ID names. */
export async function status(
  ports: StatusPorts,
  input: StatusInput,
  context?: ToolExecutionContext,
): Promise<JsonValue> {
  const offset = input.offset ?? 0;
  const user = !context?.taskId;
  if (input.id === null) {
    if (!user) throw new InputError('Listing what is open requires the user conversation');
    return overview(ports, input, offset, context);
  }
  const { id } = input;
  if (id.startsWith('msg_')) {
    if (!user) throw new InputError('The project inbox requires the user conversation');
    return messageDetail(ports, id, offset, context);
  }
  if (id.startsWith('task_') && !user)
    throw new InputError('Agent tasks require the user conversation');
  try {
    const found = id.startsWith('task_')
      ? await taskDetail(ports, parseId('task', id), input, offset)
      : ports.mcp?.read(id, offset);
    if (found !== undefined && object(found)['status'] !== 'unavailable') return found;
  } catch (error) {
    if (!user || !ports.inbox) throw unknownId(error);
  }
  // An outcome of another conversation in this folder is read from the project inbox.
  const other = user
    ? ports.inbox?.read({ view: 'recap', offset, id, topic: null }, context)
    : undefined;
  if (other && object(other)['available'] !== false) return other;
  throw unknownId();
}

function unknownId(cause?: unknown): InputError {
  const detail =
    cause instanceof Error && !(cause instanceof InputError) ? ` (${cause.message})` : '';
  return new InputError(
    `Unknown ID${detail}. Use a task_, call_ or msg_ ID or a resultId that status or mcp_call returned.`,
  );
}

async function overview(
  ports: StatusPorts,
  input: StatusInput,
  offset: number,
  context?: ToolExecutionContext,
): Promise<JsonValue> {
  const view = input.view ?? 'open';
  if (view === 'acp') throw new InputError('view acp needs the ID of a task');
  if (view !== 'open' && !ports.inbox) throw new InputError('The project inbox is unavailable');
  const read = (name: keyof typeof inboxViews, from: number): JsonValue =>
    ports.inbox!.read(
      { view: inboxViews[name], offset: from, id: null, topic: input.topic, cursor: input.cursor },
      context,
    );
  if (view !== 'open') return read(view, offset);
  return {
    ...(await listTasks(ports, offset)),
    ...(ports.mcp ? { mcp: ports.mcp.open(0) } : {}),
    ...(ports.updates
      ? { questions: ports.updates({ view: 'questions', offset: 0, id: null }) }
      : {}),
    ...(ports.inbox ? { inbox: read('open', 0) } : {}),
  };
}

async function taskDetail(
  ports: StatusPorts,
  id: TaskId,
  input: StatusInput,
  offset: number,
): Promise<JsonValue> {
  const result = await ports.agents.status(id, true);
  const length = Math.min(input.length ?? 16000, 16000);
  if (input.view === 'acp')
    return { ...resultData(result), ...object(ports.agents.acpResult(id, offset, length)) };
  return {
    ...resultData(result),
    canSteer: ports.agents.canSteer(result),
    ...taskRequests(ports.pending?.() ?? [], id),
    ...resultPage(result, offset, length),
  };
}

/** A conversation's own question or notice first, then the other conversations of the folder. */
function messageDetail(
  ports: StatusPorts,
  id: string,
  offset: number,
  context?: ToolExecutionContext,
): JsonValue {
  const own = ['questions', 'notices'] as const;
  for (const view of own) {
    try {
      if (ports.updates) return ports.updates({ view, offset, id });
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
    }
  }
  for (const view of ['recap', 'shared_notices', 'notice_history'] as const) {
    const found = ports.inbox?.read({ view, offset, id, topic: null }, context);
    if (found && object(found)['available'] !== false) return found;
  }
  throw new InputError('No question or notice with this ID is open. Use an ID from status.');
}

async function listTasks(ports: StatusPorts, offset: number) {
  const page = await ports.agents.tasks(offset, true);
  const pending = ports.pending?.() ?? [];
  return {
    ...page,
    tasks: page.tasks.map((result) => ({
      ...resultData(result, 240),
      canSteer: ports.agents.canSteer(result),
      ...taskRequests(pending, result.taskId),
    })),
  };
}

function resultPage(result: AgentResult, offset: number, length: number) {
  const page = textPage(result.output, offset, length);
  const nextOffset = page.end < result.output.length ? page.end : null;
  return {
    output: page.text,
    outputTruncated: nextOffset !== null,
    total: result.output.length,
    nextOffset,
  };
}
function resultData(result: AgentResult, maxOutput = 2000) {
  const activity = result.activity;
  return {
    taskId: result.taskId,
    ...(result.agent !== undefined ? { agent: result.agent } : {}),
    executionRoute: result.executionRoute ?? 'unknown',
    ...(result.title !== undefined ? { title: result.title } : {}),
    ...(result.workingFolder ? { workingFolder: result.workingFolder } : {}),
    ...(result.statusError ? { statusError: result.statusError } : {}),
    state: result.state,
    ...(result.statusNotice ? { statusNotice: result.statusNotice } : {}),
    ...(result.taskGeneration === undefined ? {} : { taskGeneration: result.taskGeneration }),
    ...(result.rejectionCode ? { rejectionCode: result.rejectionCode } : {}),
    ...(result.usage ? { usage: { ...result.usage } } : {}),
    output: result.output.slice(0, maxOutput),
    outputTruncated: result.output.length > maxOutput,
    ...(result.silenceMs === undefined ? {} : { silenceMs: result.silenceMs }),
    ...(activity ? { activity: compactActivity(activity) } : {}),
  };
}
function taskRequests(pending: PendingInput[], id: TaskId) {
  const requests = pending
    .filter((request) => request.taskId === id || request.relatedTaskId === id)
    .map((request) => ({
      requestId: request.requestId,
      kind: request.kind,
      source: request.source,
      question: request.question,
      options: request.options.map((option) => ({ ...option })),
      details: request.details,
      ...(request.relatedTaskId ? { relatedTaskId: request.relatedTaskId } : {}),
      ...(request.workingFolder ? { workingFolder: request.workingFolder } : {}),
      ...(request.approval ? { approval: { ...request.approval } } : {}),
    }));
  return requests.length ? { requests } : {};
}
function compactActivity(activity: NonNullable<AgentResult['activity']>) {
  const toolCalls = [...activity.toolCalls].sort(
    (a, b) =>
      Number(['pending', 'in_progress'].includes(b.status)) -
      Number(['pending', 'in_progress'].includes(a.status)),
  );
  const subagents = [...activity.subagents].sort(
    (a, b) =>
      Number(['pending', 'running'].includes(b.status)) -
      Number(['pending', 'running'].includes(a.status)),
  );
  const plan = [...activity.plan].sort(
    (a, b) => Number(a.status === 'completed') - Number(b.status === 'completed'),
  );
  return {
    ...activity,
    truncated:
      activity.truncated ||
      toolCalls.length > 8 ||
      subagents.length > 8 ||
      plan.length > 8 ||
      [...toolCalls, ...subagents].some((entry) => entry.title.length > 120) ||
      plan.some((entry) => entry.content.length > 120),
    toolCalls: toolCalls.slice(0, 8).map((call) => ({ ...call, title: call.title.slice(0, 120) })),
    subagents: subagents
      .slice(0, 8)
      .map((child) => ({ ...child, title: child.title.slice(0, 120) })),
    plan: plan.slice(0, 8).map((entry) => ({ ...entry, content: entry.content.slice(0, 120) })),
  };
}
