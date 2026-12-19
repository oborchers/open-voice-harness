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
