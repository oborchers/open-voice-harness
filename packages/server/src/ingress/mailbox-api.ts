import { parseAgentReportInput, parseAgentTakeInput, jobPrincipal } from '@ovh/core';
import type { MailboxTaker } from '@ovh/core';
import type {
  AgentReportInput,
  AgentReportResult,
  AgentTakeResult,
  AgentTurnInput,
  TakenAgentTask,
} from '@ovh/core/contracts';
import { validIdentity, type RequestIdentity } from './credentials';
import { revoked } from './api-errors';
import type { MailboxCaller } from './mcp-jobs';
import { complete, McpError } from './mcp-task';
import { readJson } from './request-json';

export interface AgentMailbox {
  /** The pull agent that a token of this sender takes tasks for. */
  agentFor(sender: string): string | undefined;
  take(agent: string, by: MailboxTaker, holder: string): AgentTakeResult;
  report(agent: string, input: AgentReportInput): AgentReportResult;
  /** One moment of a hooked session's turn. Returns the task that is handed to it now. */
  turn(
    agent: string,
    by: MailboxTaker,
    input: AgentTurnInput,
    request: string,
  ): TakenAgentTask | undefined;
}

export const mailboxToolName = (name: unknown): boolean =>
  name === 'agent_take' || name === 'agent_report';

/** Only an issued local token whose sender names a pull agent, and only as the one such token. */
export function mailboxCaller(
  mailbox: AgentMailbox | undefined,
  identity: RequestIdentity,
): MailboxCaller | 'shared-sender' | undefined {
  if (identity.kind !== 'local-token') return;
  const agent = mailbox?.agentFor(identity.sender);
  if (!agent) return;
  if (!identity.ownsSender()) return 'shared-sender';
  return { agent, sender: identity.sender, token: jobPrincipal(identity.owner) };
}

function mailboxOperation(
  mailbox: AgentMailbox,
  caller: MailboxCaller,
  name: unknown,
  input: unknown,
): AgentTakeResult | AgentReportResult {
  if (name === 'agent_take')
    return mailbox.take(caller.agent, caller, parseAgentTakeInput(input).holder);
  return mailbox.report(caller.agent, parseAgentReportInput(input));
}

export function callMailboxTool(
  mailbox: AgentMailbox,
  caller: MailboxCaller,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const result = mailboxOperation(mailbox, caller, params['name'], params['arguments']);
  return complete({
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result,
    isError: false,
  });
}

const routes: Record<string, string> = {
  '/v1/agents/take': 'agent_take',
  '/v1/agents/report': 'agent_report',
};

export async function mailboxRoute(
  request: Request,
  mailbox: AgentMailbox | undefined,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  const name = routes[new URL(request.url).pathname];
  if (!name || request.method !== 'POST') return;
  const input = await readJson(request);
  if (!validIdentity(identity)) return revoked();
  const caller = mailboxCaller(mailbox, identity);
  if (!mailbox || !caller || caller === 'shared-sender')
    return Response.json(
      {
        error:
          caller === 'shared-sender'
            ? 'Two tokens share the sender of this agent. Revoke all but one.'
            : 'Only the token of a pull agent may take and report tasks',
      },
      { status: 403 },
    );
  try {
    return Response.json(mailboxOperation(mailbox, caller, name, input));
  } catch (error) {
    if (!(error instanceof McpError) || !('status' in error)) throw error;
    return Response.json({ error: error.message }, { status: error.status as number });
  }
}
