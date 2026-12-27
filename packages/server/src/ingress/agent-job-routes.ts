import { ownsResource, parseAgentEvent, type Store } from '@ovh/core';
import type { AgentEvent } from '@ovh/core/contracts';
import type { AgentJobs } from './mcp-jobs';
import { ServiceUnavailable, revoked } from './api-errors';
import {
  principal,
  backendSender,
  jobCredential,
  validIdentity,
  type RequestIdentity,
} from './credentials';
import { readJson } from './request-json';
import { agentJobApi } from './agent-job-api';
import { mailboxRoute, type AgentMailbox } from './mailbox-api';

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

/** The task operations of an outside program and of a session that takes tasks. */
export async function jobsRoute(
  request: Request,
  options: { jobs?: AgentJobs; mailbox?: AgentMailbox },
  identity: RequestIdentity,
) {
  const taken = await mailboxRoute(request, options.mailbox, identity);
  if (taken) return taken;
  const access = jobCredential(identity);
  return agentJobApi(request, {
    ...(options.jobs ? { jobs: options.jobs } : {}),
    sender: identity.sender,
    ...(access ? { access } : {}),
  });
}
