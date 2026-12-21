import { parseId, InputError } from '@ovh/core/contracts';
import type {
  JsonValue,
  AgentResult,
  AgentAcceptance,
  AgentTaskPage,
  AgentWorkingFolder,
  AnswerInput,
  TaskText,
  RequestAnswer,
  PendingInput,
  MessageDeferInput,
  ConversationUpdatesInput,
  InboxReadInput,
  StatusInput,
  ToolExecutionContext,
  TaskId,
  ToolRegistration,
} from '@ovh/core/contracts';
import { object, text } from './rpc';
import { agentDefinitions } from './generated/tools';
import { answer } from './answer';
import { status, type StatusPorts } from './status';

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
  backchannel?: boolean;
  updates?: boolean;
  workingFolder?: boolean;
}) {
  return agentDefinitions.filter(
    ({ name }) =>
      (name !== 'approval_mode' || options.approvalMode) &&
      (name !== 'agent_working_folder' || options.workingFolder) &&
      (name !== 'conversation_updates' || options.updates) &&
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
  /** Answers a back-channel question of this or another conversation. */
  message?: (id: string, text: string, context?: ToolExecutionContext) => Promise<RequestAnswer>;
  updates?: (input: ConversationUpdatesInput) => JsonValue;
  inbox?: { read(input: InboxReadInput, context?: ToolExecutionContext): JsonValue };
  mcp?: NonNullable<StatusPorts['mcp']>;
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
    agent_cancel: (args) => ports.agents.requestCancel(taskId(text(args['task_id']))),
    answer: (args, context) => answer(ports, args as unknown as AnswerInput, context),
    status: (args, context) => status(ports, args as unknown as StatusInput, context),
    message_defer: (args) =>
      Promise.resolve(
        ports.backchannel!.defer(args['msg_id'] === null ? null : text(args['msg_id'])),
      ),
    message_resume: () => Promise.resolve(ports.backchannel!.resume()),
    conversation_updates: (args) =>
      Promise.resolve(ports.updates!(args as unknown as ConversationUpdatesInput)),
  };
}

export function registerAgentTools(ports: AgentToolPorts): void {
  const handlers = agentHandlers(ports);
  for (const definition of agentToolCatalog({
    approvalMode: Boolean(ports.approvalMode),
    backchannel: Boolean(ports.backchannel),
    updates: Boolean(ports.updates),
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
      return handlers[definition.name]!(args, context);
    });
}
function attachmentIds(value: JsonValue | undefined) {
  const ids = (value ?? []) as string[];
  if (ids.length > 20 || new Set(ids).size !== ids.length)
    throw new InputError('At most 20 unique attachments are allowed');
  return ids.map((id) => parseId('upl', id));
}
