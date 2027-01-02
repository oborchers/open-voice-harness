import {
  Conflict,
  DecisionMissing,
  DecisionRefused,
  parseDecisionPut,
  parseDecisionRead,
  parseDecisionReport,
  parseRecipientList,
  type Author,
} from '@ovh/core';
import { InputError, InvalidInput } from '@ovh/core/contracts';
import { readEntries, reportOn, type DecisionDesk } from './decision-api';
import { reply } from './mcp-artifacts';
import { McpError, object } from './mcp-task';

export const decisionToolName = (name: unknown): boolean =>
  typeof name === 'string' && (name.startsWith('decision_') || name === 'recipients_put');

interface DecisionContext {
  author: Author;
  signal: AbortSignal;
  valid: () => boolean;
  rejected(error: unknown): void;
}

async function run(
  desk: DecisionDesk,
  name: unknown,
  args: Record<string, unknown>,
  { author, signal, valid }: DecisionContext,
): Promise<Record<string, unknown>> {
  const { decisions, folder } = desk;
  const reader = { principal: author.principal };
  switch (name) {
    case 'decision_put':
      return reply(decisions.put(folder, parseDecisionPut(args), author));
    case 'decision_read': {
      const query = parseDecisionRead(args);
      if (query.id) return reply(decisions.get(folder, query.id, reader));
      return reply(await readEntries(desk, query, { reader, signal, valid }));
    }
    case 'decision_report': {
      const input = parseDecisionReport(args);
      if (!input.id) throw new InvalidInput('id is required');
      return reply(reportOn(desk, input.id, input, author));
    }
    case 'recipients_put': {
      const { recipients } = parseRecipientList(args);
      return reply({
        recipients: decisions.orders.setRecipients(folder, author.principal, recipients),
      });
    }
    default:
      throw new McpError(-32602, 'Unknown tool');
  }
}

/** A refusal comes back as a tool result, so that the agent reads why and what stands now. */
export async function callDecisionTool(
  desk: DecisionDesk,
  params: Record<string, unknown>,
  context: DecisionContext,
): Promise<Record<string, unknown>> {
  try {
    return await run(desk, params['name'], object(params['arguments']), context);
  } catch (error) {
    context.rejected(error);
    if (error instanceof DecisionMissing)
      return reply({ code: 'not_found', error: error.message }, true);
    if (error instanceof DecisionRefused)
      return reply({ error: error.message, decision: error.decision }, true);
    if (error instanceof InputError || error instanceof Conflict)
      return reply({ error: error.message }, true);
    throw error;
  }
}
