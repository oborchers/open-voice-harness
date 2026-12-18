import { parseId, textPage, InputError } from '@ovh/core/contracts';
import type {
  JsonValue,
  AgentResult,
  AgentAcceptance,
  AgentResultInput,
  AgentTaskPage,
  AgentWorkingFolder,
  TaskText,
  RequestAnswer,
  PendingInput,
  MessageDeferInput,
  ConversationUpdatesInput,
  InboxReadInput,
  InboxAnswerInput,
  ToolExecutionContext,
  TaskId,
  ToolRegistration,
} from '@ovh/core/contracts';
import { object, text } from './rpc';
import { agentDefinitions } from './generated/tools';

type FolderSelection = { resumeTaskId?: TaskId; workingFolder?: string };

/** Structural service port keeps adapters independent of core implementation. */
export interface AgentToolService {
  list(): JsonValue;
  tasks(offset?: number, forModel?: boolean): Promise<AgentTaskPage>;
  requestCancel(taskId: TaskId): Promise<JsonValue>;
  start(name: string): Promise<JsonValue>;
  submit(
    name: string,
    prompt: TaskText,
    key: string,
    attachments?: import('@ovh/core/contracts').AttachmentId[],
    options?: FolderSelection & { voiceCallId?: string },
  ): AgentAcceptance;
  status(taskId: TaskId, forModel?: boolean): Promise<AgentResult>;
  canSteer(result: Pick<AgentResult, 'taskId' | 'state'>): boolean;
  fetchResult(taskId: TaskId, forModel?: boolean): Promise<AgentResult>;
  acpResult(taskId: TaskId, offset?: number, length?: number): JsonValue;
  cancel(taskId: TaskId): Promise<'requested'>;
  steer(taskId: TaskId, prompt: TaskText, voiceCallId?: string): Promise<void>;
}
function taskId(value: string) {
  return parseId('task', value);
}
function folderSelection(args: { [key: string]: JsonValue }): FolderSelection {
  const resume = args['resume_task_id'];
  const folder = args['working_folder'];
  return {
    ...(typeof resume === 'string' ? { resumeTaskId: taskId(resume) } : {}),
    ...(typeof folder === 'string' ? { workingFolder: folder } : {}),
  };
}
function target(args: Record<string, JsonValue>): string {
  const name = args['agent'];
  if (typeof name !== 'string')
    throw new InputError(
      'Name an agent or choose a default in Settings. For an existing task, name its original agent.',
    );
  return name;
}
export function agentToolCatalog(options: {
  approvalMode: boolean;
  askAnswer: boolean;
  backchannel?: boolean;
  updates?: boolean;
  inbox?: boolean;
  workingFolder?: boolean;
}) {
  return agentDefinitions.filter(
    ({ name }) =>
      (name !== 'approval_mode' || options.approvalMode) &&
      (name !== 'ask_answer' || options.askAnswer) &&
      (name !== 'agent_working_folder' || options.workingFolder) &&
      (name !== 'conversation_updates' || options.updates) &&
      (!['inbox_read', 'inbox_answer'].includes(name) || options.inbox) &&
      (!['message_defer', 'message_resume'].includes(name) || options.backchannel),
  );
}
interface AgentToolPorts {
  registry: ToolRegistration;
  agents: AgentToolService;
  workingFolder?: (name: string, selection: FolderSelection) => AgentWorkingFolder;
  answer: (value: RequestAnswer) => Promise<RequestAnswer>;
  prompt: (text: string) => TaskText;
  pending?: () => PendingInput[];
  approvalMode?: (mode: 'get' | 'ask' | 'auto') => JsonValue;
  askAnswer?: (id: string, text: string) => Promise<RequestAnswer>;
  updates?: (input: ConversationUpdatesInput) => JsonValue;
  inbox?: {
    read(input: InboxReadInput, context?: ToolExecutionContext): JsonValue;
    answer(input: InboxAnswerInput, context?: ToolExecutionContext): Promise<RequestAnswer>;
  };
  backchannel?: {
    defer(id: MessageDeferInput['msg_id']): { deferred: number };
    resume(): { scheduled: number };
  };
}

function agentHandlers(ports: AgentToolPorts): {
  [name: string]: (
    args: { [key: string]: JsonValue },
    context?: ToolExecutionContext,
  ) => Promise<JsonValue>;
} {
  return {
    approval_mode: (args) =>
      Promise.resolve(ports.approvalMode!(args['mode'] as 'get' | 'ask' | 'auto')),
    agent_list: () => Promise.resolve(ports.agents.list()),
    agent_tasks: (args, context) => listTasks(ports, Number(args['offset'] ?? 0), !context?.taskId),
    agent_start: (args) => ports.agents.start(text(args['agent'])),
    agent_working_folder: (args) => {
      const agent = target(args);
      return Promise.resolve({ agent, ...ports.workingFolder!(agent, folderSelection(args)) });
    },
    agent_submit: (args, context) =>
      Promise.resolve({
        ...ports.agents.submit(
          target(args),
          ports.prompt(text(args['prompt'])),
          text(args['idempotency_key']),
          attachmentIds(args['attachments']),
          {
            ...folderSelection(args),
            ...(context?.voiceCallId ? { voiceCallId: context.voiceCallId } : {}),
          },
        ),
      }),
    agent_status: (args, context) =>
      statusResult(ports, taskId(text(args['task_id'])), !context?.taskId),
    agent_result: (args, context) =>
      agentResult(ports.agents, args as unknown as AgentResultInput, !context?.taskId),
    agent_cancel: (args) => ports.agents.requestCancel(taskId(text(args['task_id']))),
    agent_steer: async (args, context) => {
      const id = taskId(text(args['task_id']));
      await ports.agents.steer(id, ports.prompt(text(args['prompt'])), context?.voiceCallId);
      return { taskId: id, state: 'requested' };
    },
    ask_answer: async (args) => {
      return { ...(await ports.askAnswer!(text(args['msg_id']), text(args['answer']))) };
    },
    message_defer: (args) =>
      Promise.resolve(
        ports.backchannel!.defer(args['msg_id'] === null ? null : text(args['msg_id'])),
      ),
    message_resume: () => Promise.resolve(ports.backchannel!.resume()),
    conversation_updates: (args) =>
      Promise.resolve(ports.updates!(args as unknown as ConversationUpdatesInput)),
    inbox_read: (args, context) =>
      Promise.resolve(ports.inbox!.read(args as unknown as InboxReadInput, context)),
    inbox_answer: async (args, context) => ({
      ...(await ports.inbox!.answer(args as unknown as InboxAnswerInput, context)),
    }),
    request_answer: async (args) => ({ ...(await ports.answer(requestAnswer(args))) }),
  };
}

export function registerAgentTools(ports: AgentToolPorts): void {
  const handlers = agentHandlers(ports);
  for (const definition of agentToolCatalog({
    approvalMode: Boolean(ports.approvalMode),
    askAnswer: Boolean(ports.askAnswer),
    backchannel: Boolean(ports.backchannel),
    updates: Boolean(ports.updates),
    inbox: Boolean(ports.inbox),
    workingFolder: Boolean(ports.workingFolder),
  }))
    ports.registry.register(definition, (input, _signal, context) => {
      const args = object(input);
      if (
        context?.taskId &&
        (definition.name === 'agent_working_folder' ||
          (definition.name === 'agent_submit' && typeof args['working_folder'] === 'string'))
      )
        throw new InputError('Working folder selection requires the user conversation');
      if (context?.taskId && ['inbox_read', 'inbox_answer'].includes(definition.name))
        throw new InputError('The project inbox requires the user conversation');
      return handlers[definition.name]!(args, context);
    });
}
async function statusResult(
  ports: { agents: AgentToolService; pending?: () => PendingInput[] },
  id: TaskId,
  forModel: boolean,
) {
  const result = await ports.agents.status(id, forModel);
  return {
    ...resultData(result),
    canSteer: ports.agents.canSteer(result),
    ...taskRequests(ports.pending?.() ?? [], id),
  };
}
async function agentResult(agents: AgentToolService, input: AgentResultInput, forModel: boolean) {
  const id = taskId(input.task_id);
  const result = await agents.fetchResult(id, forModel);
  if (input.view !== 'acp') return resultPage(result, input);
  return {
    ...resultData(result),
    ...object(agents.acpResult(id, input.offset ?? 0, input.length ?? 16000)),
  };
}
async function listTasks(
  ports: { agents: AgentToolService; pending?: () => PendingInput[] },
  offset: number,
  forModel: boolean,
): Promise<JsonValue> {
  const page = await ports.agents.tasks(offset, forModel);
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
function attachmentIds(value: JsonValue | undefined) {
  const ids = (value ?? []) as string[];
  if (ids.length > 20 || new Set(ids).size !== ids.length)
    throw new InputError('At most 20 unique attachments are allowed');
  return ids.map((id) => parseId('upl', id));
}
function requestAnswer(args: { [key: string]: JsonValue }): RequestAnswer {
  const outcome = args['outcome'];
  if (outcome !== 'answered' && outcome !== 'declined') throw new Error('Invalid answer outcome');
  const answer: RequestAnswer = { requestId: parseId('req', text(args['request_id'])), outcome };
  if (args['scope'] === 'once' || args['scope'] === 'task' || args['scope'] === 'session')
    answer.scope = args['scope'];
  if (typeof args['option_id'] === 'string') answer.optionId = args['option_id'];
  if (typeof args['text'] === 'string') answer.text = args['text'];
  if (typeof args['content_json'] === 'string')
    answer.content = JSON.parse(args['content_json']) as JsonValue;
  return answer;
}

function resultPage(result: AgentResult, args: AgentResultInput) {
  const offset = args.offset ?? 0;
  const length = Math.min(args.length ?? 16000, 16000);
  const page = textPage(result.output, offset, length);
  const output = page.text;
  const nextOffset = page.end < result.output.length ? page.end : null;
  return {
    ...resultData(result),
    output,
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
