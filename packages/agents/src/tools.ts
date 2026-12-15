import { parseId, textPage, InputError } from '@ovh/core/contracts';
import type {
  JsonValue,
  AgentResult,
  AgentResultInput,
  AgentTaskPage,
  TaskText,
  RequestAnswer,
  PendingInput,
  MessageDeferInput,
  TaskId,
  ToolRegistration,
} from '@ovh/core/contracts';
import { object, text } from './rpc';
import { agentDefinitions } from './generated/tools';

/** Structural service port keeps adapters independent of core implementation. */
export interface AgentToolService {
  list(): JsonValue;
  tasks(offset?: number): Promise<AgentTaskPage>;
  requestCancel(taskId: TaskId): Promise<JsonValue>;
  start(name: string): Promise<JsonValue>;
  submit(
    name: string,
    prompt: TaskText,
    key: string,
    attachments?: import('@ovh/core/contracts').AttachmentId[],
    options?: { resumeTaskId?: TaskId; voiceCallId?: string },
  ): { taskId: string; state: string };
  status(taskId: TaskId): Promise<AgentResult>;
  canSteer(result: Pick<AgentResult, 'taskId' | 'state'>): boolean;
  fetchResult(taskId: TaskId): Promise<AgentResult>;
  acpResult(taskId: TaskId, offset?: number, length?: number): JsonValue;
  cancel(taskId: TaskId): Promise<'requested'>;
  steer(taskId: TaskId, prompt: TaskText, voiceCallId?: string): Promise<void>;
}
function taskId(value: string) {
  return parseId('task', value);
}
function submissionOptions(resume: JsonValue | undefined, voiceCallId?: string) {
  return {
    ...(typeof resume === 'string' ? { resumeTaskId: taskId(resume) } : {}),
    ...(voiceCallId ? { voiceCallId } : {}),
  };
}
export function agentToolCatalog(options: {
  approvalMode: boolean;
  askAnswer: boolean;
  backchannel?: boolean;
}) {
  return agentDefinitions.filter(
    ({ name }) =>
      (name !== 'approval_mode' || options.approvalMode) &&
      (name !== 'ask_answer' || options.askAnswer) &&
      (!['message_defer', 'message_resume'].includes(name) || options.backchannel),
  );
}
export function registerAgentTools(ports: {
  registry: ToolRegistration;
  agents: AgentToolService;
  answer: (value: RequestAnswer) => Promise<RequestAnswer>;
  prompt: (text: string) => TaskText;
  pending?: () => PendingInput[];
  approvalMode?: (mode: 'get' | 'ask' | 'auto') => JsonValue;
  askAnswer?: (id: string, text: string) => Promise<RequestAnswer>;
  backchannel?: {
    defer(id: MessageDeferInput['msg_id']): { deferred: number };
    resume(): { scheduled: number };
  };
}): void {
  const handlers: {
    [name: string]: (
      args: { [key: string]: JsonValue },
      voiceCallId?: string,
    ) => Promise<JsonValue>;
  } = {
    approval_mode: (args) =>
      Promise.resolve(ports.approvalMode!(args['mode'] as 'get' | 'ask' | 'auto')),
    agent_list: () => Promise.resolve(ports.agents.list()),
    agent_tasks: (args) => listTasks(ports, Number(args['offset'] ?? 0)),
    agent_start: (args) => ports.agents.start(text(args['agent'])),
    agent_submit: (args, voiceCallId) =>
      Promise.resolve({
        ...ports.agents.submit(
          text(args['agent']),
          ports.prompt(text(args['prompt'])),
          text(args['idempotency_key']),
          attachmentIds(args['attachments']),
          submissionOptions(args['resume_task_id'], voiceCallId),
        ),
      }),
    agent_status: async (args) => {
      const result = await ports.agents.status(taskId(text(args['task_id'])));
      return {
        ...resultData(result),
        canSteer: ports.agents.canSteer(result),
        ...taskRequests(ports.pending?.() ?? [], result.taskId),
      };
    },
    agent_result: async (args) => {
      const input = args as unknown as AgentResultInput;
      const id = taskId(input.task_id);
      const result = await ports.agents.fetchResult(id);
      return input.view === 'acp'
        ? {
            ...resultData(result),
            ...object(ports.agents.acpResult(id, input.offset ?? 0, input.length ?? 16000)),
          }
        : resultPage(result, input);
    },
    agent_cancel: (args) => ports.agents.requestCancel(taskId(text(args['task_id']))),
    agent_steer: async (args, voiceCallId) => {
      const id = taskId(text(args['task_id']));
      await ports.agents.steer(id, ports.prompt(text(args['prompt'])), voiceCallId);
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
    request_answer: async (args) => ({ ...(await ports.answer(requestAnswer(args))) }),
  };
  for (const definition of agentToolCatalog({
    approvalMode: Boolean(ports.approvalMode),
    askAnswer: Boolean(ports.askAnswer),
    backchannel: Boolean(ports.backchannel),
  }))
    ports.registry.register(definition, (input, _signal, context) =>
      handlers[definition.name]!(object(input), context?.voiceCallId),
    );
}
async function listTasks(
  ports: { agents: AgentToolService; pending?: () => PendingInput[] },
  offset: number,
): Promise<JsonValue> {
  const page = await ports.agents.tasks(offset);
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
    .filter((request) => request.taskId === id)
    .map(({ requestId, kind, source, question, options, details, approval }) => ({
      requestId,
      kind,
      source,
      question,
      options: options.map((option) => ({ ...option })),
      details,
      ...(approval ? { approval: { ...approval } } : {}),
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
