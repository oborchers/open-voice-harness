import type { LiveTool } from '@ovh/core/contracts';

export const searchTool = 'mcp_discover';
export const callTool = 'mcp_call';

/**
 * A model that has a second way to call a declared tool takes it. So mcp_call is offered only while
 * a connected tool has no declaration of its own.
 */
export function withoutSpareCall(leavesOut: (offered: ReadonlySet<string>) => boolean) {
  return (tools: LiveTool[]): LiveTool[] =>
    leavesOut(new Set(tools.map(({ name }) => name)))
      ? tools
      : tools.filter(({ name }) => name !== callTool);
}

/** The search tool says which tools an offer leaves out, the same for every provider. */
export function namingUndeclared(undeclared: (offered: ReadonlySet<string>) => string | undefined) {
  return (tools: LiveTool[]): LiveTool[] => {
    if (!tools.some(({ name }) => name === searchTool)) return tools;
    const note = undeclared(new Set(tools.map(({ name }) => name)));
    if (!note) return tools;
    return tools.map((tool) =>
      tool.name === searchTool ? { ...tool, description: `${tool.description}\n${note}` } : tool,
    );
  };
}
