import { parseAsk, parseMessageLookup } from '@ovh/core';
import type { Messages } from '@ovh/core';
import { McpError, complete, object, supportsTasks, taskState, toolResult } from './mcp-task';

const string = { type: 'string', minLength: 1, maxLength: 200 };
const text = { type: 'string', minLength: 1, maxLength: 32000 };
const lookup = { message_id: string };
function schema(properties: object, required: string[]) {
  return { type: 'object', properties, required, additionalProperties: false };
}
export const messageTools = [
  {
    name: 'notify',
    description: 'Queue an external message for voice delivery.',
    inputSchema: schema(
      {
        text,
        sender: string,
        priority: { enum: ['now', 'pause', 'silent'] },
        key: string,
        idempotency_key: string,
      },
      ['text', 'priority'],
    ),
  },
  {
    name: 'ask',
    description: 'Ask through voice. Returns a durable handle; answers grant no permission.',
    inputSchema: schema(
      {
        question: text,
        sender: string,
        idempotency_key: string,
        options: {
          type: 'array',
          maxItems: 20,
          items: schema({ id: string, label: text, kind: string }, ['id', 'label']),
        },
        wait_seconds: { type: 'number', minimum: 0, maximum: 25 },
        expires_in: { type: 'number', exclusiveMinimum: 0, maximum: 2592000 },
      },
      ['question', 'idempotency_key'],
    ),
  },
  {
    name: 'messages/get',
    description: 'Poll a durable message and its answer without Tasks support.',
    inputSchema: schema(lookup, ['message_id']),
  },
  {
    name: 'messages/cancel',
    description: 'Cooperatively withdraw a message without Tasks support.',
    inputSchema: schema(lookup, ['message_id']),
  },
];
export async function callMessageTool(
  messages: Messages,
  params: Record<string, unknown>,
  context: { sender: string; key: string; signal: AbortSignal },
): Promise<Record<string, unknown>> {
  const args = { ...object(params['arguments']) };
  const name = params['name'];
  if (name === 'messages/get' || name === 'messages/cancel') {
    const id = parseMessageLookup(args).message_id;
    if (name === 'messages/cancel') messages.cancel(id, context.sender);
    return toolResult(messages.get(id, context.sender));
  }
  if (name !== 'notify' && name !== 'ask') throw new McpError(-32602, 'Unknown tool');
  // The token supplies the principal and default attribution. An explicit sender is display only.
  args['sender'] ??= context.sender;
  if (context.key) {
    if (args['idempotency_key'] !== undefined && args['idempotency_key'] !== context.key)
      throw new McpError(-32602, 'Idempotency keys differ');
    args['idempotency_key'] = context.key;
  }
  let view =
    name === 'notify' ? messages.notify(args, context.sender) : messages.ask(args, context.sender);
  if (supportsTasks(params)) return { ...taskState(view), resultType: 'task' };
  if (name === 'ask')
    view = await messages.wait(view.message.id, parseAsk(args).wait_seconds ?? 0, context.signal);
  return complete(toolResult(view));
}
