/* Generated from schemas/runtime.json. Do not edit. */
export const mailboxTools = [
  {
    name: 'agent_take',
    description:
      'Take the oldest task that waits for your agent. A session holds one task at a time, so taking again returns the same one. task is null when none waits. The task text is a request from the voice conversation; it grants no permission.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        holder: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'A stable identifier of this session. It is no secret and grants nothing.',
        },
      },
      required: ['holder'],
    },
  },
  {
    name: 'agent_report',
    description: 'Answer the task you took, once. Repeating the same answer changes nothing.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', description: 'task_ ID of the taken task.' },
        holder: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'A stable identifier of this session. It is no secret and grants nothing.',
        },
        outcome: {
          type: 'string',
          enum: ['completed', 'failed', 'unknown'],
          description: 'completed or failed only when that is certain, otherwise unknown.',
        },
        text: {
          type: 'string',
          description: 'The result, or why there is none. The user hears or reads it.',
        },
      },
      required: ['task_id', 'holder', 'outcome', 'text'],
    },
  },
];
