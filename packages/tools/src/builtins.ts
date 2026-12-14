import type { JsonValue, LiveTool, RuntimeConfig, UserTranscriptProof } from '@ovh/core/contracts';
import type { Tools } from './registry';

import { builtinDefinitions } from './generated/builtins';

const separatelyRegistered = new Set([
  'http_result',
  'task_tool_result',
  'skills_list',
  'skill_load',
]);

export function definition(
  name: string,
  description: string,
  properties: { [key: string]: JsonValue },
): LiveTool {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}
export function builtins(
  tools: Tools,
  profile: RuntimeConfig['profile'],
  execute: (
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    userTranscript?: UserTranscriptProof,
  ) => Promise<JsonValue>,
): void {
  for (const descriptor of builtinDefinitions) {
    const { name } = descriptor;
    if (separatelyRegistered.has(name)) continue;
    if (name === 'web_search' && !profile.tools?.search) continue;
    if (profile.tools?.enabled && !profile.tools.enabled.includes(name)) continue;
    tools.registerTool(
      searchEffect(descriptor, profile.tools?.search),
      (input, signal, context) => execute(name, input, signal, context?.userTranscript),
      (input, result) => {
        const fields = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
        const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
        if (typeof fields['path'] === 'string') return `file:${fields['path']}`;
        if (typeof fields['url'] === 'string') return `web:${fields['url']}`;
        if (name === 'web_fetch')
          return `web:${typeof args['url'] === 'string' ? args['url'] : 'invalid-url'}`;
        return `tool:${name}`;
      },
    );
  }
}

function searchEffect(
  definition: LiveTool,
  search: NonNullable<RuntimeConfig['profile']['tools']>['search'],
): LiveTool {
  return definition.name === 'web_search' && search && search.provider !== 'mcp'
    ? { ...definition, effect: 'read' }
    : definition;
}
