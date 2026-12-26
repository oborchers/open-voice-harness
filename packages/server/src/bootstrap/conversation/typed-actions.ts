import { typedDefinitions } from '@ovh/agents';
import type { JsonValue, LiveTool } from '@ovh/core/contracts';

/**
 * Typed text is no spoken confirmation: a typed message may prepare a confirmation and send a
 * follow-up to a task, nothing else. The offer, its field texts, the instruction and the check of
 * each call follow from this here. The call keeps its own texts.
 */
export function typedActions(strings: Record<string, string>) {
  return {
    instructions: strings['typed_task_instructions'] ?? '',
    offer: (tools: LiveTool[]) =>
      tools.map((tool) => ({ ...tool, ...typedDefinitions[tool.name] })),
    allows: (name: string, input?: JsonValue) =>
      name !== 'answer' || input === undefined || followUp(input),
  };
}

function followUp(input: JsonValue): boolean {
  return (
    !!input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    typeof input['id'] === 'string' &&
    input['id'].startsWith('task_')
  );
}
