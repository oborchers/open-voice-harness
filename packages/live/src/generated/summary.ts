/* Generated from schemas/runtime.json. Do not edit. */
export const summarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { conversation: { type: 'string' }, important: { type: 'string' } },
  required: ['conversation', 'important'],
} as const;
