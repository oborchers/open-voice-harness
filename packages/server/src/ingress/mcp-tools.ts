import { VoiceInactive, parseAsk, parseMessageLookup, parseVoiceStatusInput } from '@ovh/core';
import type { Messages } from '@ovh/core';
import { McpError, object, supportsTasks, taskState, toolResult } from './mcp-task';

interface MessageToolContext {
  sender: string;
  key: string;
  signal: AbortSignal;
  display?: string;
  backend?: string;
}

export { messageTools } from './generated/message-tools';
export async function callMessageTool(
  messages: Messages,
  params: Record<string, unknown>,
  context: MessageToolContext,
): Promise<Record<string, unknown>> {
  const args = { ...object(params['arguments']) };
  const name = params['name'];
  if (name === 'voice_status') {
    const input = parseVoiceStatusInput(
      params['arguments'] === undefined ? {} : params['arguments'],
    );
    return toolResult(messages.voiceStatus(input, context.sender, context.backend));
  }
  if (name === 'messages/get' || name === 'messages/cancel') {
    const id = parseMessageLookup(args).message_id;
    return toolResult(
      name === 'messages/cancel'
        ? messages.cancel(id, context.sender)
        : messages.get(id, context.sender),
    );
  }
  if (name !== 'notify' && name !== 'ask') throw new McpError(-32602, 'Unknown tool');
  attributeMessage(args, context);
  let view;
  try {
    view =
      name === 'notify'
        ? messages.notify(args, context.sender, context.backend)
        : messages.ask(args, context.sender, context.backend);
  } catch (error) {
    if (!(error instanceof VoiceInactive)) throw error;
    return toolResult(error.result(), true);
  }
  // A notice is done once it is stored. Only a question waits for something.
  if (name === 'ask') {
    if (supportsTasks(params)) return { ...taskState(view), resultType: 'task' };
    view = await messages.wait(view.message.id, parseAsk(args).wait_seconds ?? 0, context.signal);
  }
  return toolResult(view);
}

function attributeMessage(args: Record<string, unknown>, context: MessageToolContext): void {
  // The token supplies the principal and default attribution. An explicit sender is display only.
  args['sender'] ??= context.display ?? context.sender;
  if (!context.key) return;
  if (args['idempotency_key'] !== undefined && args['idempotency_key'] !== context.key)
    throw new McpError(-32602, 'Idempotency keys differ');
  args['idempotency_key'] = context.key;
}
