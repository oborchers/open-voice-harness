import { parseId, InputError } from '@ovh/core/contracts';
import type {
  JsonValue,
  AgentWorkingFolder,
  AnswerInput,
  PreviewAnswerInput,
  TaskText,
  RequestAnswer,
  PendingInput,
  MessageDeferInput,
  ConversationUpdatesInput,
  Fetched,
  InboxReadInput,
  ArtifactInput,
  RecallInput,
  CallControlInput,
  ToolExecutionContext,
  ToolRegistration,
} from '@ovh/core/contracts';
import { object, text } from './rpc';
import { agentDefinitions, previewDefinitions } from './generated/tools';
import { deskAnswer, deskStatus, withPreview, type DeskPort } from './desk';
import { answer } from './answer';
import { configuredAgent, offeringAgents } from './agent-choice';
import { artifactTool, type ArtifactToolPorts } from './artifact';
import { status, type StatusPorts } from './status';

import type { AgentToolService, FolderSelection } from './status';
export type { AgentToolService } from './status';
function taskId(value: string) {
  return parseId('task', value);
}
function resumeTaskId(value: string) {
  try {
    return taskId(value);
  } catch {
    throw new InputError(
      'Invalid resume_task_id. Nothing was sent. Omit resume_task_id for a new task, or pass the ID of the task to continue.',
    );
  }
}
function folderSelection(args: { [key: string]: JsonValue }): FolderSelection {
  const resume = args['resume_task_id'];
  const folder = args['working_folder'];
  return {
    ...(typeof resume === 'string' ? { resumeTaskId: resumeTaskId(resume) } : {}),
    ...(typeof folder === 'string' ? { workingFolder: folder } : {}),
  };
}
function target(args: Record<string, JsonValue>): string {
  const name = args['agent'];
  if (typeof name !== 'string') {
    // An unreadable task ID also keeps the default agent from being filled in, so name it first.
    folderSelection(args);
    throw new InputError(
      'Name an agent or choose a default in Settings. For an existing task, name its original agent.',
    );
  }
  return name;
}
export function agentToolCatalog(options: {
  approvalMode: boolean;
  backchannel?: boolean;
  updates?: boolean;
  workingFolder?: boolean;
  artifacts?: boolean;
  calls?: boolean;
  recall?: boolean;
}) {
  // A tool that needs a part of the runtime is offered only with it.
  const needs: { [name: string]: boolean | undefined } = {
    artifact: options.artifacts,
    approval_mode: options.approvalMode,
    agent_working_folder: options.workingFolder,
    conversation_updates: options.updates,
    message_defer: options.backchannel,
    message_resume: options.backchannel,
    call_control: options.calls,
    recall: options.recall,
  };
  return agentDefinitions.filter(({ name }) => !(name in needs) || needs[name]);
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
  updates?: (input: ConversationUpdatesInput, fetched?: Fetched) => JsonValue;
  inbox?: { read(input: InboxReadInput, context?: ToolExecutionContext): JsonValue };
  mcp?: NonNullable<StatusPorts['mcp']>;
  artifacts?: ArtifactToolPorts;
  desk?: DeskPort;
  /** Names a call that carries no ID of its own. */
  requestId?: () => string;
  /** Word search in earlier conversations and shown texts. */
  recall?: (input: RecallInput) => JsonValue;
  /** `spoken` marks a request of the voice model, whose hang-up waits for its last words. */
  controlCall?: (action: CallControlInput['action'], spoken: boolean) => boolean;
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
    artifact: (args, context) =>
      Promise.resolve(artifactTool(ports.artifacts!, args as unknown as ArtifactInput, context)),
    approval_mode: (args) =>
      Promise.resolve(ports.approvalMode!(args['mode'] as 'get' | 'ask' | 'auto')),
    call_control: (args, context) => {
      const { action } = args as unknown as CallControlInput;
      return Promise.resolve({
        accepted: ports.controlCall!(action, Boolean(context?.voiceCallId)),
      });
    },
    recall: (args) => Promise.resolve(ports.recall!(args as unknown as RecallInput)),
    agent_list: () => Promise.resolve(ports.agents.list()),
    agent_start: (args) => {
      const agent = text(args['agent']);
      return configuredAgent(ports.agents, agent, () => ports.agents.start(agent));
    },
    agent_working_folder: (args) => {
      const agent = target(args);
      return configuredAgent(ports.agents, agent, () => ({
        agent,
        ...ports.workingFolder!(agent, folderSelection(args)),
      }));
    },
    agent_submit: (args, context) => {
      const agent = target(args);
      return configuredAgent(ports.agents, agent, () => ({
        ...ports.agents.submit(
          agent,
          ports.prompt(text(args['prompt'])),
          text(args['idempotency_key']),
          attachmentIds(args['attachments']),
          {
            ...folderSelection(args),
            choice: { model: text(args['model']), effort: text(args['effort']) },
            ...(context?.voiceCallId ? { voiceCallId: context.voiceCallId } : {}),
          },
        ),
      }));
    },
    agent_cancel: (args) => ports.agents.requestCancel(taskId(text(args['task_id']))),
    answer: (args, context) => {
      const desk = deskAnswer(
        ports.desk,
        args as unknown as PreviewAnswerInput,
        () => context?.invocationId ?? ports.requestId!(),
        context,
      );
      if (desk !== undefined) return Promise.resolve(desk);
      return answer(ports, args as unknown as AnswerInput, context);
    },
    status: async (args, context) =>
      deskStatus(ports.desk, args, context) ?? status(ports, args, context),
    message_defer: (args) =>
      Promise.resolve(
        ports.backchannel!.defer(args['msg_id'] === null ? null : text(args['msg_id'])),
      ),
    message_resume: () => Promise.resolve(ports.backchannel!.resume()),
    conversation_updates: (args, context) =>
      Promise.resolve(
        ports.updates!(args as unknown as ConversationUpdatesInput, context?.fetched),
      ),
  };
}

export function registerAgentTools(ports: AgentToolPorts): void {
  const handlers = agentHandlers(ports);
  for (const definition of agentToolCatalog({
    approvalMode: Boolean(ports.approvalMode),
    backchannel: Boolean(ports.backchannel),
    updates: Boolean(ports.updates),
    workingFolder: Boolean(ports.workingFolder),
    artifacts: Boolean(ports.artifacts),
    calls: Boolean(ports.controlCall),
    recall: Boolean(ports.recall),
  })) {
    const offered = offeringAgents(definition, ports.agents);
    const preview = ports.desk && previewDefinitions[definition.name];
    ports.registry.register(
      preview ? withPreview(offered, preview, () => ports.desk!.enabled()) : offered,
      (input, _signal, context) => {
        const args = object(input);
        if (
          context?.taskId &&
          (definition.name === 'agent_working_folder' ||
            (definition.name === 'agent_submit' && typeof args['working_folder'] === 'string'))
        )
          throw new InputError('Working folder selection requires the user conversation');
        return handlers[definition.name]!(args, context);
      },
      // With the preview's fields accepted at all times: the switch can change during a call.
      (preview ?? definition).parameters,
    );
  }
}
function attachmentIds(value: JsonValue | undefined) {
  const ids = (value ?? []) as string[];
  if (ids.length > 20 || new Set(ids).size !== ids.length)
    throw new InputError('At most 20 unique attachments are allowed');
  return ids.map((id) => parseId('upl', id));
}
