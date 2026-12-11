/* Generated from schemas/runtime.json. Do not edit. */
export const agentStatusTool = {
  name: 'agent_status',
  description: 'Read observed task status.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { task_id: { type: 'string' } },
    required: ['task_id'],
  },
} as const;
