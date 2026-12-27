import {
  jobPrincipal,
  ownsResource,
  taskText,
  type AgentTasks,
  type Messages,
  type Store,
} from '@ovh/core';
import { InputError, parseId, textPage } from '@ovh/core/contracts';
import type {
  AgentAcceptance,
  AgentResultInput,
  ExternalAgentResult,
  ExternalAgentSubmitInput,
  JsonValue,
  RuntimeConfig,
  SessionId,
  Task,
} from '@ovh/core/contracts';
import {
  JobAccessError,
  requireCurrent,
  type AgentJobs,
  type JobAccess,
} from '../ingress/mcp-jobs';

interface Owner {
  services: {
    beforeAgentOperation(
      name: string,
      input: JsonValue,
    ): Promise<{ allowed: boolean; reason: string }>;
  };
  tools: { definitions(): { name: string }[] };
  agentControl: { agents: AgentTasks; messages: Messages };
}
/** Return an explicit projection of one task, never the conversation or other records. */
interface JobOptions {
  store: Store;
  folder: string;
  profile: RuntimeConfig['profile'];
  current(): SessionId;
  use<R>(id: SessionId, operation: (runtime: Owner) => Promise<R>): Promise<R>;
}
export function agentJobs(options: JobOptions): AgentJobs {
  const { store } = options;
  return {
    external: (id) => {
      const record = store.record(id);
      return Boolean(record && 'conversationId' in record && record.data['requester']);
    },
    snapshot: (id, requester) => project(owned(options, id, requester)),
    submit: (input, sender, access) => submitJob(options, input, sender, access),
    async read(id, access, page, operation = 'agent_status') {
      requireCurrent(access);
      const task = owned(options, id, access.owner);
      return options.use(task.sessionId, async (runtime) => {
        await authorize(runtime, operation, { task_id: id, ...page });
        requireCurrent(access);
        await runtime.agentControl.agents.status(task.id);
        requireCurrent(access);
        return {
          ...project(owned(options, id, access.owner), page),
          ...(page?.view === 'acp'
            ? store.acpOutput.page(task.id, page.offset ?? 0, page.length ?? 16000)
            : {}),
        };
      });
    },
    async cancel(id, access) {
      requireCurrent(access);
      const task = owned(options, id, access.owner);
      await options.use(task.sessionId, async (runtime) => {
        await authorize(runtime, 'agent_cancel', { task_id: id });
        requireCurrent(access);
        await runtime.agentControl.agents.cancel(task.id);
      });
    },
  };
}
function project(task: Task, page?: AgentResultInput): ExternalAgentResult {
  const { data } = task;
  const output = asText(data['output']);
  const part = textPage(output, page?.offset ?? 0, Math.min(page?.length ?? 16000, 16000));
  return {
    taskId: task.id,
    state: task.state,
    agent: data.agent,
    executionRoute: data.executionRoute ?? 'unknown',
    title: data.title,
    output: part.text,
    total: output.length,
    nextOffset: part.end < output.length ? part.end : null,
    outputTruncated: part.end < output.length,
    createdAt: asText(data['createdAt']),
    lastUpdatedAt: asText(data['updatedAt']),
    contentKind: 'external',
    ...(data.rejectionCode ? { rejectionCode: data.rejectionCode } : {}),
    ...(data.rejectionMessage ? { rejectionMessage: data.rejectionMessage } : {}),
    ...(data.rejectionDetail ? { rejectionDetail: data.rejectionDetail } : {}),
    ...(data.ran ? { ran: data.ran } : {}),
  };
}

function asText(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : '';
}

function owned(options: JobOptions, id: string, requester: string): Task {
  const { store } = options;
  let task;
  try {
    task = store.record(parseId('task', id));
  } catch {
    throw new JobAccessError(404);
  }
  if (
    !task ||
    !('conversationId' in task) ||
    !ownsResource(requester, task.data['requester']) ||
    store.session(task.sessionId).folder !== options.folder
  )
    throw new JobAccessError(404);
  return task;
}

async function submitJob(
  options: JobOptions,
  input: ExternalAgentSubmitInput,
  sender: string,
  access: JobAccess,
): Promise<ExternalAgentResult> {
  const { store } = options;
  requireCurrent(access);
  if (!access.submit || !access.owner) throw new JobAccessError(403);
  if (!agentJobTargetAllowed(options.profile, input.agent)) throw new JobAccessError(403);
  const scope = JSON.stringify([options.folder, 'agent-job', access.owner]);
  const prior = store.idempotentResult<AgentAcceptance>(scope, input.idempotency_key);
  const previous = input.resume_task_id
    ? owned(options, input.resume_task_id, access.owner)
    : undefined;
  const sessionId = jobSession(
    options,
    input.conversation_id,
    prior ? owned(options, prior.taskId, access.owner).sessionId : undefined,
    previous?.sessionId,
    access.owner,
  );
  return options.use(sessionId, async (runtime) => {
    await authorize(runtime, 'agent_submit', {
      agent: input.agent,
      prompt: input.prompt,
      idempotency_key: input.idempotency_key,
      ...(input.resume_task_id ? { resume_task_id: input.resume_task_id } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.topic ? { topic: input.topic } : {}),
    });
    requireCurrent(access);
    const owner = runtime.agentControl;
    const accepted = owner.agents.submit(
      input.agent,
      taskText(input.prompt),
      input.idempotency_key,
      [],
      {
        owner: access.owner,
        scope,
        choice: { model: input.model, effort: input.effort },
        ...(input.topic ? { topic: input.topic } : {}),
        ...(previous ? { resumeTaskId: previous.id } : {}),
      },
    );
    owner.messages.notify(
      {
        text: (options.profile.strings['agent_job_received'] ?? '').replaceAll('{sender}', sender),
        sender,
        priority: 'pause',
        task_id: accepted.taskId,
        idempotency_key: `agent-job-notice:${accepted.taskId}`,
      },
      jobPrincipal(access.owner),
    );
    return project(owned(options, accepted.taskId, access.owner));
  });
}

function jobSession(
  options: JobOptions,
  conversation: ExternalAgentSubmitInput['conversation_id'],
  prior: SessionId | undefined,
  previous: SessionId | undefined,
  owner: string,
): SessionId {
  const selected =
    conversation && options.store.conversations.get(options.folder, conversation).sessionId;
  const current = options.current();
  if (
    selected &&
    selected !== current &&
    selected !== prior &&
    selected !== previous &&
    !options.store.messageRouting.hasOwner(selected, jobPrincipal(owner), owner)
  )
    throw new JobAccessError(404);
  const session = prior ?? selected ?? previous ?? current;
  if ((selected && selected !== session) || (previous && previous !== session))
    throw new InputError('Task and conversation differ');
  return session;
}

function agentJobTargetAllowed(profile: RuntimeConfig['profile'], agent: string): boolean {
  return (
    profile.agent_jobs?.agents?.includes(agent) === true &&
    profile.agents !== undefined &&
    Object.hasOwn(profile.agents, agent)
  );
}

/** An external read is offered when the voice model's `status` tool is. */
const offeredAs = (name: string) =>
  name === 'agent_status' || name === 'agent_result' ? 'status' : name;

async function authorize(runtime: Owner, name: string, input: JsonValue): Promise<void> {
  if (!runtime.tools.definitions().some((tool) => tool.name === offeredAs(name)))
    throw new InputError('Agent operation is disabled');
  const decision = await runtime.services.beforeAgentOperation(name, input);
  if (!decision.allowed) throw new InputError(decision.reason || 'Agent operation denied');
}
