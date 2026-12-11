/* Generated from schemas/runtime.json. Do not edit. */
export const summarySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    topics: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 180 } },
    decisions: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 180 } },
    openPoints: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 180 } },
    names: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 180 } },
    numbers: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 180 } },
  },
  required: ['topics', 'decisions', 'openPoints', 'names', 'numbers'],
} as const;
