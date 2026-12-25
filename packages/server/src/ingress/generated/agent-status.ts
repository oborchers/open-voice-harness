/* Generated from schemas/runtime.json. Do not edit. */
export const agentStatusTool = {
  name: 'agent_status',
  description: 'Read the state of this one task. Only its owner can read it.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { task_id: { type: 'string', description: 'task_ ID of the task.' } },
    required: ['task_id'],
  },
} as const;
