import type { LiveTool } from '@ovh/core/contracts';

export const searchTool = 'mcp_discover';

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
