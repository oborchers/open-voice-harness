import { ownsResource, parseAgentEvent, type Store } from '@ovh/core';
import type { AgentEvent } from '@ovh/core/contracts';
import { ServiceUnavailable, revoked } from './api-errors';
import {
  principal,
  backendSender,
  jobCredential,
  validIdentity,
  type RequestIdentity,
} from './credentials';
import { Conflict } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import { JobAccessError, callJobTool, type AgentJobs, type JobAccess } from './mcp-jobs';
import { McpError } from './mcp-task';
import { readJson } from './request-json';

const methods: Record<string, string> = {
  '/v1/agents/submit': 'agent_submit',
  '/v1/agents/status': 'agent_status',
  '/v1/agents/result': 'agent_result',
  '/v1/agents/cancel': 'agent_cancel',
};
/** Both transports use the same validated tool operation and durable owner. */
export async function agentJobApi(
  request: Request,
  ports: {
    jobs?: AgentJobs;
    sender: string;
    access?: JobAccess;
  },
): Promise<Response | undefined> {
  const name = methods[new URL(request.url).pathname];
  if (!name || request.method !== 'POST') return;
  if (!ports.jobs) return Response.json({ error: 'Agent jobs unavailable' }, { status: 503 });
  try {
    const result = await callJobTool(
      ports.jobs,
      { name, arguments: await readJson(request) },
      {
        sender: ports.sender,
        key: request.headers.get('idempotency-key') ?? '',
        ...(ports.access ? { access: ports.access } : {}),
      },
    );
    return Response.json(result['structuredContent']);
  } catch (error) {
    if (error instanceof JobAccessError)
      return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof Conflict || error instanceof InputError) throw error;
    if (error instanceof McpError) throw new InputError(error.message);
    throw error;
  }
}

const json = (value: unknown, status = 200) => Response.json(value, { status });

export async function acceptAgentEvent(
  request: Request,
  options: { store: Store; agentEvents?: (event: AgentEvent, sender: string) => void },
  identity: RequestIdentity,
  folder: string,
): Promise<Response> {
  if (!options.agentEvents) throw new ServiceUnavailable('Agent ingress unavailable');
  const event = parseAgentEvent(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  const task = options.store.record(event.taskId);
  if (
    !task ||
    !('conversationId' in task) ||
    !ownsResource(backendSender(identity), task.data['principal']) ||
    options.store.session(task.sessionId).folder !== folder
  )
    return json({ error: 'Task not found' }, 404);
  return json(
    options.store.mutate(
      `${principal(identity)}:agent-event:${event.taskId}`,
      request.headers.get('idempotency-key') ?? '',
      JSON.stringify(event),
      () => {
        options.agentEvents!(event, identity.sender);
        return { accepted: true };
      },
    ),
  );
}

export function jobsRoute(
  request: Request,
  options: { jobs?: AgentJobs },
  identity: RequestIdentity,
) {
  const access = jobCredential(identity);
  return agentJobApi(request, {
    ...(options.jobs ? { jobs: options.jobs } : {}),
    sender: identity.sender,
    ...(access ? { access } : {}),
  });
}
