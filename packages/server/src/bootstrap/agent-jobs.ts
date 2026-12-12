import { taskText, type AgentTasks, type Messages, type Store } from '@ovh/core';
import { InputError, parseId, textPage } from '@ovh/core/contracts';
import type {
  AgentAcceptance,
  ExternalAgentResult,
  ExternalAgentSubmitInput,
  JsonValue,
  RuntimeConfig,
  SessionId,
  Task,
} from '@ovh/core/contracts';
import { JobAccessError, type AgentJobs, type JobAccess } from '../ingress/mcp-jobs';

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
  load(id: SessionId): Owner;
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
    async read(id, requester, page, operation = 'agent_status') {
      const task = owned(options, id, requester);
      const runtime = options.load(task.sessionId);
      await authorize(runtime, operation, { task_id: id, ...page });
      await runtime.agentControl.agents.status(task.id);
      return project(owned(options, id, requester), page);
    },
    async cancel(id, requester) {
      const task = owned(options, id, requester);
      const runtime = options.load(task.sessionId);
      await authorize(runtime, 'agent_cancel', { task_id: id });
      await runtime.agentControl.agents.cancel(task.id);
    },
  };
}
function project(
  task: Task,
  page: { offset?: number | null; length?: number | null } = {},
): ExternalAgentResult {
  const { data } = task;
  const output = asText(data['output']);
  const part = textPage(output, page.offset ?? 0, page.length ?? 16000);
  return {
    taskId: task.id,
    state: task.state,
    agent: data.agent,
    title: data.title,
    output: part.text,
    total: output.length,
    nextOffset: part.end < output.length ? part.end : null,
    outputTruncated: part.end < output.length,
    createdAt: asText(data['createdAt']),
    lastUpdatedAt: asText(data['updatedAt']),
    contentKind: 'external',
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
    !requester ||
    !('conversationId' in task) ||
    task.data['requester'] !== requester ||
    store.snapshot(task.sessionId).session.folder !== options.folder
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
  if (!access.submit || !access.owner) throw new JobAccessError(403);
  if (!agentJobTargetAllowed(options.profile, input.agent)) throw new JobAccessError(403);
  const scope = JSON.stringify([options.folder, 'agent-job', access.owner]);
  const prior = store.idempotentResult<AgentAcceptance>(scope, input.idempotency_key);
  const sessionId = prior
    ? owned(options, prior.taskId, access.owner).sessionId
    : input.conversation_id
      ? store.conversations.get(options.folder, input.conversation_id).sessionId
      : options.current();
  if (
    input.conversation_id &&
    store.conversations.get(options.folder, input.conversation_id).sessionId !== sessionId
  )
    throw new InputError('Task and conversation differ');
  const runtime = options.load(sessionId);
  await authorize(runtime, 'agent_submit', {
    agent: input.agent,
    prompt: input.prompt,
    idempotency_key: input.idempotency_key,
  });
  const owner = runtime.agentControl;
  const accepted = owner.agents.submit(
    input.agent,
    taskText(input.prompt),
    input.idempotency_key,
    [],
    {
      owner: access.owner,
      scope,
    },
  );
  const task = owned(options, accepted.taskId, access.owner);
  owner.messages.notify(
    {
      text: (options.profile.strings['agent_job_received'] ?? '').replaceAll('{sender}', sender),
      sender,
      priority: 'pause',
      task_id: accepted.taskId,
      idempotency_key: `agent-job-notice:${accepted.taskId}`,
    },
    asText(task.data['principal']),
  );
  return project(owned(options, accepted.taskId, access.owner));
}

export function agentJobTargetAllowed(profile: RuntimeConfig['profile'], agent: string): boolean {
  return (
    profile.agent_jobs?.agents?.includes(agent) === true &&
    profile.agents !== undefined &&
    Object.hasOwn(profile.agents, agent)
  );
}

async function authorize(runtime: Owner, name: string, input: JsonValue): Promise<void> {
  if (!runtime.tools.definitions().some((tool) => tool.name === name))
    throw new InputError('Agent operation is disabled');
  const decision = await runtime.services.beforeAgentOperation(name, input);
  if (!decision.allowed) throw new InputError(decision.reason || 'Agent operation denied');
}
