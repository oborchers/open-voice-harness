/* Generated from schemas/runtime.json. Do not edit. */
export const agentStatusTool = {
  name: 'agent_status',
  description:
    'Read observed task status before answering whether work has started, is running or has finished. Starting or accepted alone never proves running. In a voice session, open requests for this task appear in requests. Use agent_result to read the complete report in pages.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { task_id: { type: 'string' } },
    required: ['task_id'],
  },
} as const;
