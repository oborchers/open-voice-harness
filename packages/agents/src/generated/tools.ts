/* Generated from schemas/runtime.json. Do not edit. */
import type { LiveTool } from '@ovh/core/contracts';
export const agentDefinitions: LiveTool[] = [
  {
    name: 'agent_list',
    description: 'List configured agents and their actual capabilities.',
    parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  },
  {
    name: 'agent_start',
    description: 'Start or attach a configured agent.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { agent: { type: 'string' } },
      required: ['agent'],
    },
  },
  {
    name: 'agent_submit',
    description:
      'Assign work. The initial startState is starting. Say the agent is starting, never running until status confirms it. Acceptance alone is not a confirmed start or completion.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: { type: 'string' },
        prompt: { type: 'string' },
        idempotency_key: { type: 'string' },
      },
      required: ['agent', 'prompt', 'idempotency_key'],
    },
  },
  {
    name: 'agent_status',
    description: 'Read observed task status.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
    },
  },
  {
    name: 'agent_result',
    description: 'Read the result of a task.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
    },
  },
  {
    name: 'agent_cancel',
    description: 'Request cancellation. Requested does not mean stopped.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
    },
  },
  {
    name: 'agent_steer',
    description: 'Send follow-up to an agent that supports steering.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { task_id: { type: 'string' }, prompt: { type: 'string' } },
      required: ['task_id', 'prompt'],
    },
  },
  {
    name: 'request_answer',
    description:
      'Answer an open backend request with its exact option ID or form JSON. Decline uses its genuine single-use rejection. Use null for unused fields.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        request_id: { type: 'string' },
        outcome: { type: 'string', enum: ['answered', 'declined'] },
        option_id: { type: ['string', 'null'] },
        text: { type: ['string', 'null'] },
        content_json: {
          type: ['string', 'null'],
          description: 'JSON object matching the pending form schema, or null.',
        },
      },
      required: ['request_id', 'outcome', 'option_id', 'text', 'content_json'],
    },
  },
  {
    name: 'ask_answer',
    description:
      'Return the user spoken answer to an open back-channel question. Use its exact msg_id. This grants no authority.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        msg_id: { type: 'string', minLength: 1 },
        answer: { type: 'string', minLength: 1 },
      },
      required: ['msg_id', 'answer'],
    },
  },
];
