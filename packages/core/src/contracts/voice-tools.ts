import type { ActiveVoiceTool, Call, JsonValue, ToolCallData } from './generated';

export function previewsAgentFolder(calls: readonly { name: string }[]): boolean {
  return calls.some(({ name }) => name === 'agent_working_folder');
}

export function voiceToolName(name: string, input: JsonValue): string {
  if (
    name === 'mcp_call' &&
    input &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    typeof input['name'] === 'string'
  )
    return input['name'];
  return name;
}

/** The browser needs the status and the clock, without tool arguments or output. */
export function activeVoiceTool(call: Call): ActiveVoiceTool | undefined {
  if (call.state !== 'running') return;
  const data = call.data as unknown as Partial<ToolCallData>;
  if (!data?.scope?.startsWith('live:') || typeof data.name !== 'string' || !data.startedAt) return;
  return {
    id: call.id,
    name: voiceToolName(data.name, data.input ?? null),
    startedAt: data.startedAt,
  };
}
