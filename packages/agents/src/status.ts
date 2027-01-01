import { InputError, parseId, textPage } from '@ovh/core/contracts';
import type {
  AgentAcceptance,
  AgentTaskPage,
  TaskText,
  AgentResult,
  ConversationUpdatesInput,
  Fetched,
  InboxReadInput,
  JsonValue,
  PendingInput,
  StatusInput,
  PreviewStatusInput,
  TaskId,
  ToolExecutionContext,
} from '@ovh/core/contracts';
import { object } from './rpc';
import type { DeskPort } from './desk';

export type FolderSelection = { resumeTaskId?: TaskId; workingFolder?: string };
/** A model and effort as the request named them. Blank means not named. */
type ModelSelection = { choice?: { model: string; effort: string } };

/** Structural service port keeps adapters independent of core implementation. */
export interface AgentToolService {
  list(): JsonValue;
  /** The configured agents alone. Unlike list it reads no preference, so registration can use it. */
  names(): string[];
  assertConfigured(name: string): void;
  tasks(offset?: number, forModel?: boolean, fetched?: Fetched): Promise<AgentTaskPage>;
  requestCancel(taskId: TaskId): Promise<JsonValue>;
  start(name: string): Promise<JsonValue>;
  submit(
    name: string,
    prompt: TaskText,
    key: string,
    attachments?: import('@ovh/core/contracts').AttachmentId[],
    options?: FolderSelection & ModelSelection & { voiceCallId?: string },
  ): AgentAcceptance;
  status(taskId: TaskId, forModel?: boolean, fetched?: Fetched): Promise<AgentResult>;
  canSteer(result: Pick<AgentResult, 'taskId' | 'state'>): boolean;
  fetchResult(taskId: TaskId, forModel?: boolean): Promise<AgentResult>;
  acpResult(taskId: TaskId, offset?: number, length?: number): JsonValue;
  cancel(taskId: TaskId): Promise<'requested'>;
  steer(taskId: TaskId, prompt: TaskText, voiceCallId?: string): Promise<void>;
}

/** Ports behind `status`. Each is absent when its source is not configured. */
export interface StatusPorts {
  agents: AgentToolService;
  pending?: () => PendingInput[];
  updates?: (input: ConversationUpdatesInput, fetched?: Fetched) => JsonValue;
  inbox?: { read(input: InboxReadInput, context?: ToolExecutionContext): JsonValue };
  desk?: Pick<DeskPort, 'enabled' | 'brief'>;
  mcp?: {
    open(offset: number): JsonValue;
    read(id: string, offset: number, fetched?: Fetched): JsonValue;
  };
}

const pageLength = 16000;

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
  if (input.id === undefined) {
    if (!user) throw new InputError('Listing what is open requires the user conversation');
    return overview(ports, input, offset, context);
  }
  const { id } = input;
  if (!user && (id.startsWith('msg_') || id.startsWith('task_')))
    throw new InputError('Tasks and the project inbox require the user conversation');
  if (id.startsWith('msg_')) return messageDetail(ports, id, offset, context);
  const own = await ownDetail(ports, input, id, offset, context);
  if (own !== undefined) return own;
  // An outcome of another conversation in this folder is read from the project inbox.
  const other = user
    ? ports.inbox?.read({ view: 'recap', offset, id, topic: null }, context)
    : undefined;
  if (other && object(other)['available'] !== false) return other;
  throw unknownId();
}

/** A task of this conversation, an MCP task call or a saved MCP result. Undefined when there is none. */
async function ownDetail(
  ports: StatusPorts,
  input: StatusInput,
  id: string,
  offset: number,
  context?: ToolExecutionContext,
): Promise<JsonValue | undefined> {
  const user = !context?.taskId;
  try {
    const found = id.startsWith('task_')
      ? await taskDetail(ports, parseId('task', id), input, offset, context?.fetched)
      : ports.mcp?.read(id, offset, context?.fetched);
    return found !== undefined && object(found)['status'] === 'unavailable' ? undefined : found;
  } catch (error) {
    if (user && ports.inbox) return undefined;
    throw unknownId(error);
  }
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
  // The switch can turn off during a call whose offer still names the preview's view.
  const view = (input as PreviewStatusInput).view ?? 'open';
  if (view === 'acp') throw new InputError('view acp needs the ID of a task');
  // The list of decisions belongs to the canvas preview, which is off.
  if (view === 'decisions') throw new InputError('view decisions is unavailable');
  if (view !== 'open' && !ports.inbox) throw new InputError('The project inbox is unavailable');
  const read = (name: keyof typeof inboxViews, from: number): JsonValue =>
    ports.inbox!.read(
      {
        view: inboxViews[name],
        offset: from,
        id: null,
        topic: input.topic ?? null,
        cursor: input.cursor ?? null,
      },
      context,
    );
  if (view !== 'open') return read(view, offset);
  return {
    ...(await listTasks(ports, offset, context?.fetched)),
    ...(ports.mcp ? { mcp: ports.mcp.open(offset) } : {}),
    ...(ports.updates
      ? { questions: ports.updates({ view: 'questions', offset: 0 }, context?.fetched) }
      : {}),
    ...(ports.inbox ? { inbox: read('open', 0) } : {}),
    ...(ports.desk?.enabled() ? (ports.desk.brief() as Record<string, JsonValue>) : {}),
  };
}

async function taskDetail(
  ports: StatusPorts,
  id: TaskId,
  input: StatusInput,
  offset: number,
  fetched?: Fetched,
): Promise<JsonValue> {
  const result = await ports.agents.status(id, true, fetched);
  if (input.view === 'acp')
    return { ...resultData(result), ...object(ports.agents.acpResult(id, offset, pageLength)) };
  return {
    ...resultData(result),
    canSteer: ports.agents.canSteer(result),
    ...taskRequests(ports.pending?.() ?? [], id, fetched),
    ...resultPage(result, offset, pageLength),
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
      if (ports.updates) return ports.updates({ view, offset, id }, context?.fetched);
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

async function listTasks(ports: StatusPorts, offset: number, fetched?: Fetched) {
  const page = await ports.agents.tasks(offset, true, fetched);
  const pending = ports.pending?.() ?? [];
  return {
    ...page,
    tasks: page.tasks.map((result) => ({
      ...resultData(result, 240),
      canSteer: ports.agents.canSteer(result),
      ...taskRequests(pending, result.taskId, fetched),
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
function rejection({ rejectionCode, rejectionMessage, rejectionDetail }: AgentResult) {
  return {
    ...(rejectionCode ? { rejectionCode } : {}),
    ...(rejectionMessage ? { rejectionMessage } : {}),
    ...(rejectionDetail ? { rejectionDetail: { ...rejectionDetail } } : {}),
  };
}
/** The list shows the start of each text. The status of the task holds them whole. */
function followUps(result: AgentResult, maxText: number) {
  if (!result.followUps) return {};
  return {
    followUps: result.followUps.map((entry) => ({
      ...entry,
      text: entry.text.slice(0, maxText),
      ...(entry.text.length > maxText ? { textTruncated: true } : {}),
    })),
  };
}
function resultData(result: AgentResult, maxOutput = 2000) {
  const activity = result.activity;
  return {
    taskId: result.taskId,
    ...(result.agent !== undefined ? { agent: result.agent } : {}),
    executionRoute: result.executionRoute ?? 'unknown',
    ...(result.title !== undefined ? { title: result.title } : {}),
    ...(result.topic ? { topic: result.topic } : {}),
    ...(result.workingFolder ? { workingFolder: result.workingFolder } : {}),
    ...(result.statusError ? { statusError: result.statusError } : {}),
    state: result.state,
    ...(result.statusNotice ? { statusNotice: result.statusNotice } : {}),
    ...(result.taskGeneration === undefined ? {} : { taskGeneration: result.taskGeneration }),
    ...rejection(result),
    ...(result.ran ? { ran: { ...result.ran } } : {}),
    ...(result.usage ? { usage: { ...result.usage } } : {}),
    ...followUps(result, maxOutput === 2000 ? Infinity : maxOutput),
    output: result.output.slice(0, maxOutput),
    outputTruncated: result.output.length > maxOutput,
    ...(result.silenceMs === undefined ? {} : { silenceMs: result.silenceMs }),
    ...(activity ? { activity: compactActivity(activity) } : {}),
  };
}
function taskRequests(pending: PendingInput[], id: TaskId, fetched?: Fetched) {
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
  if (!requests.length) return {};
  fetched?.(
    'task_request',
    requests.map(({ requestId }) => ({ id: requestId, revision: 0 })),
  );
  return { requests };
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
      toolCalls.some((call) => (call.failureReason?.length ?? 0) > 120) ||
      plan.some((entry) => entry.content.length > 120),
    toolCalls: toolCalls.slice(0, 8).map((call) => ({
      ...call,
      title: call.title.slice(0, 120),
      ...(call.failureReason ? { failureReason: call.failureReason.slice(0, 120) } : {}),
    })),
    subagents: subagents
      .slice(0, 8)
      .map((child) => ({ ...child, title: child.title.slice(0, 120) })),
    plan: plan.slice(0, 8).map((entry) => ({ ...entry, content: entry.content.slice(0, 120) })),
  };
}
