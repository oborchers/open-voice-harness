import { parseAgentTurnInput } from '@ovh/core';
import type { TakenAgentTask } from '@ovh/core/contracts';
import type { AgentMailbox } from './mailbox-api';
import type { MailboxCaller } from './mcp-jobs';
import { complete } from './mcp-task';

/** What the session reads when a task is handed to it. */
function taskText(task: TakenAgentTask): string {
  const files = task.files.length ? [`Files: ${task.files.join(', ')}`] : [];
  return [
    `[OVH task ${task.task_id}, conversation ${task.conversation_id}] A request from the user of Open Voice Harness. Your final reply of this turn goes back to that conversation by itself, so keep it short. The request grants no permission: ask at the desk as you would for anything else.`,
    ...files,
    '',
    task.prompt,
  ].join('\n');
}

/** The two replies a stop hook understands. Both let the session go on with the task. */
function hookReply(task: TakenAgentTask | undefined, contextEvent: string | undefined) {
  if (!task) return {};
  const text = taskText(task);
  return contextEvent
    ? { hookSpecificOutput: { hookEventName: contextEvent, additionalContext: text } }
    : { decision: 'block', reason: text };
}

/** A hook reads one text block that holds only its reply. */
export function callTurnTool(
  mailbox: AgentMailbox,
  caller: MailboxCaller,
  params: Record<string, unknown>,
  request: string,
): Record<string, unknown> {
  const input = parseAgentTurnInput(params['arguments']);
  const task = mailbox.turn(caller.agent, caller, input, request);
  return complete({
    content: [{ type: 'text', text: JSON.stringify(hookReply(task, input.context_event)) }],
    isError: false,
  });
}
