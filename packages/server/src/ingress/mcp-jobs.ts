import { parseAgentResultInput, parseAgentTaskInput, parseExternalAgentSubmit } from '@ovh/core';
import type {
  AgentResultInput,
  ExternalAgentResult,
  ExternalAgentSubmitInput,
} from '@ovh/core/contracts';
import { complete, McpError, supportsTasks, unknownOutcome } from './mcp-task';
import type { MailboxTaker } from '@ovh/core';

export class JobAccessError extends McpError {
  constructor(readonly status: 401 | 403 | 404) {
    const message = {
      401: 'Credential expired or revoked',
      403: 'Agent submission forbidden',
      404: 'Task not found',
    }[status];
    super(-32000 - (status - 400), message);
  }
}
export interface JobAccess {
  owner: string;
  submit: boolean;
  remote?: true;
  valid?(): boolean;
  watch?(expired: () => void): () => void;
}

/** The token of a pull agent: who takes, and for which agent. */
export type MailboxCaller = MailboxTaker & { agent: string };

export interface McpAccess extends JobAccess {
  loopback?: true;
  /** Set for the token of a pull agent. */
  mailbox?: MailboxCaller;
  /** The registered name of an OAuth client. */
  displayName?: string;
}

export function requireCurrent(
  access: Pick<JobAccess, 'valid'> | undefined,
): asserts access is Pick<JobAccess, 'valid'> {
  if (!access || access.valid?.() === false) throw new JobAccessError(401);
}

export interface AgentJobs {
  external(id: string): boolean;
  submit(
    input: ExternalAgentSubmitInput,
    sender: string,
    access: JobAccess,
  ): Promise<ExternalAgentResult>;
  read(
    id: string,
    access: JobAccess,
    page?: AgentResultInput,
    operation?: 'agent_status' | 'agent_result',
  ): Promise<ExternalAgentResult>;
  snapshot(id: string, owner: string): ExternalAgentResult;
  cancel(id: string, access: JobAccess): Promise<void>;
}
const jobResult = (result: ExternalAgentResult) =>
  complete({
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result,
    isError: false,
  });
export function jobState(result: ExternalAgentResult): Record<string, unknown> {
  const base = {
    taskId: result.taskId,
    createdAt: result.createdAt,
    lastUpdatedAt: result.lastUpdatedAt,
    ttlMs: null,
    pollIntervalMs: 1000,
  };
  if (result.state === 'cancelled') return { ...base, status: 'cancelled' };
  if (result.state === 'failed')
    return { ...base, status: 'failed', error: { code: -32000, message: 'Task failed' } };
  if (result.state === 'unknown')
    return {
      ...base,
      status: 'failed',
      error: { code: -32000, message: 'Task outcome unknown', data: unknownOutcome },
    };
  if (result.state === 'completed')
    return { ...base, status: 'completed', result: jobResult(result) };
  return { ...base, status: 'working' };
}
export async function callJobTool(
  jobs: AgentJobs,
  params: Record<string, unknown>,
  context: {
    sender: string;
    key: string;
    access?: JobAccess;
  },
): Promise<Record<string, unknown>> {
  const { access } = context;
  requireCurrent(access);
  const name = params['name'];
  if (name === 'agent_submit') {
    if (!access.submit) throw new JobAccessError(403);
    const raw = params['arguments'];
    const input = parseExternalAgentSubmit(
      context.key && raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { idempotency_key: context.key, ...raw }
        : raw,
    );
    if (context.key && context.key !== input.idempotency_key)
      throw new McpError(-32602, 'Idempotency keys differ');
    const result = await jobs.submit(input, context.sender, access);
    return supportsTasks(params) ? { ...jobState(result), resultType: 'task' } : jobResult(result);
  }
  if (name === 'agent_result') {
    const input = parseAgentResultInput(params['arguments']);
    return jobResult(await jobs.read(input.task_id, access, input, 'agent_result'));
  }
  const input = parseAgentTaskInput(params['arguments']);
  if (name === 'agent_cancel') await jobs.cancel(input.task_id, access);
  return jobResult(await jobs.read(input.task_id, access));
}
