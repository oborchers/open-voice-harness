/* Generated from schemas/runtime.json. Do not edit. */
export const summarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    conversation: { type: 'string', maxLength: 12000 },
    important: { type: 'string', maxLength: 12000 },
  },
  required: ['conversation', 'important'],
} as const;
