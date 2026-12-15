/* Generated from schemas/runtime.json. Do not edit. */
export const agentStatusTool = {
  name: 'agent_status',
  description:
    'Read observed task status and the executionRoute recorded for the task before describing its progress or execution route. Use unknown if the recorded route is absent. Starting or accepted alone never proves running. In a voice session, open requests for this task appear in requests. Use agent_result to read the complete report in pages.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { task_id: { type: 'string' } },
    required: ['task_id'],
  },
} as const;
