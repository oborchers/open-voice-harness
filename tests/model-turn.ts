import { profileText, taskText } from '@ovh/core';
import type { ModelTurn } from '@ovh/core/contracts';

export function modelTurn(): ModelTurn {
  return {
    instructions: profileText('Profile rules'),
    task: taskText('Do work'),
    exchanges: [],
    tools: [
      {
        name: 'effect',
        description: 'An effect',
        parameters: {
          type: 'object',
          properties: { value: { type: 'string', pattern: '^ok$' } },
          required: [],
        },
      },
    ],
    maxOutputTokens: 100,
  };
}
