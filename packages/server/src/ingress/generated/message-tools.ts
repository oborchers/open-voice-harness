/* Generated from schemas/runtime.json. Do not edit. */
export const messageTools = [
  {
    name: 'voice_status',
    description: 'Read voice presence for the conversation resolved for this caller.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$' },
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
    },
  },
  {
    name: 'notify',
    description:
      'Queue an external message for voice delivery. The optional in_reply_to field answers an Open Voice Harness call question and is deprecated for removal on or after 2026-12-14. Its replacement is the MCP Task result (io.modelcontextprotocol/tasks). Only the requested session can send a linked reply. A linked reply always uses pause priority.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        in_reply_to: {
          type: 'string',
          pattern: '^[A-Za-z0-9_-]{1,128}$',
          description:
            'Opaque reference supplied to the session when Open Voice Harness asked a question on a call.',
          deprecated: true,
          'x-sunset': '2026-12-14',
        },
        text: { type: 'string', minLength: 1 },
        priority: { enum: ['now', 'pause', 'silent'] },
        sender: { type: 'string', minLength: 1, maxLength: 200 },
        key: { type: 'string', minLength: 1, maxLength: 200 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
        only_if_active: {
          type: 'boolean',
          description:
            'Require an attached voice client in the destination conversation when accepting this message.',
        },
        task_id: { type: 'string', pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$' },
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
      required: ['text', 'priority'],
    },
  },
  {
    name: 'ask',
    description: 'Ask through voice. Returns a durable handle; answers grant no permission.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        question: { type: 'string', minLength: 1 },
        sender: { type: 'string', minLength: 1, maxLength: 200 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
        options: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              kind: { type: 'string' },
            },
            required: ['id', 'label'],
          },
          maxItems: 20,
        },
        wait_seconds: { type: 'number', minimum: 0, maximum: 25 },
        expires_in: { type: 'number', exclusiveMinimum: 0, maximum: 2592000 },
        only_if_active: {
          type: 'boolean',
          description:
            'Require an attached voice client in the destination conversation when accepting this message.',
        },
        task_id: { type: 'string', pattern: '^task_[0-9A-HJKMNP-TV-Z]{26}$' },
        conversation_id: { type: 'string', pattern: '^conv_[0-9A-HJKMNP-TV-Z]{26}$' },
      },
      required: ['question', 'idempotency_key'],
    },
  },
  {
    name: 'messages/get',
    description: 'Poll a durable message and its answer without Tasks support.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { message_id: { type: 'string', pattern: '^msg_[0-9A-HJKMNP-TV-Z]{26}$' } },
      required: ['message_id'],
    },
  },
  {
    name: 'messages/cancel',
    description: 'Cooperatively withdraw a message without Tasks support.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { message_id: { type: 'string', pattern: '^msg_[0-9A-HJKMNP-TV-Z]{26}$' } },
      required: ['message_id'],
    },
  },
];
