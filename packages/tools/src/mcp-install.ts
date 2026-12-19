import type {
  JsonValue,
  McpContextInput,
  McpDiscoverInput,
  McpResultInput,
  McpTasksInput,
  McpTaskCancelInput,
} from '@ovh/core/contracts';
import { mcpDefinitions } from './generated/mcp';
import type { Tools } from './registry';
import type { McpToolsPort } from './mcp-tools-port';

export function installMcpTools(tools: Tools, port: McpToolsPort): void {
  tools.registerTool(mcpDefinitions.mcp_list, () => Promise.resolve(port.list()), 'mcp:catalog');
  tools.registerTool(
    mcpDefinitions.mcp_discover,
    (input, signal) => {
      const args = input as unknown as McpDiscoverInput;
      return port.discover(args.server, signal, args.cursor ?? undefined);
    },
    'mcp:catalog',
  );
  tools.registerTool(
    mcpDefinitions.mcp_call,
    (input, signal, context) => {
      const args = input as { name: string; arguments: string };
      return port.execute(args.name, JSON.parse(args.arguments) as JsonValue, signal, context);
    },
    (input, _result, dispatchSource) =>
      dispatchSource ?? port.source((input as { name: string }).name),
    (input) => {
      const args = input as { name: string; arguments: string };
      const approvalKey = port.knownRoute(args.name)?.approvalKey ?? 'mcp:unavailable';
      return { name: args.name, input: JSON.parse(args.arguments) as JsonValue, approvalKey };
    },
  );
  tools.registerTool(
    mcpDefinitions.mcp_context,
    (input, signal) => mcpContext(port, input as unknown as McpContextInput, signal),
    (input) => contextSource(input as unknown as McpContextInput),
  );
  tools.registerTool(
    mcpDefinitions.mcp_result,
    (input) => {
      const args = input as unknown as McpResultInput;
      return Promise.resolve(
        port.tasks?.result(args.result_id, args.offset) ??
          port.results.page(args.result_id, args.offset),
      );
    },
    (input) => {
      const id = (input as unknown as McpResultInput).result_id;
      return port.tasks?.resultSource(id) ?? port.results.source(id);
    },
  );
  tools.registerTool(
    mcpDefinitions.mcp_auth,
    (input, signal) => port.login((input as { server: string }).server, signal),
    'mcp:auth',
  );
  if (port.tasks) {
    const tasks = port.tasks;
    tools.registerTool(
      mcpDefinitions.mcp_tasks,
      (input) => {
        const { call_id, offset } = input as unknown as McpTasksInput;
        const result = call_id ? tasks.detail(call_id, offset ?? 0) : tasks.list(offset ?? 0);
        return Promise.resolve(port.results.pack(result, 'mcp:tasks'));
      },
      'mcp:tasks',
    );
    tools.registerTool(
      mcpDefinitions.mcp_task_cancel,
      (input) => tasks.cancel((input as unknown as McpTaskCancelInput).call_id),
      'mcp:tasks',
    );
  }
}

async function mcpContext(
  port: McpToolsPort,
  input: McpContextInput,
  signal?: AbortSignal,
): Promise<JsonValue> {
  const server = port.available(input.server);
  if (!server) return { status: 'unavailable' };
  if (
    server.source.source === 'codex' &&
    server.source.config.transport === 'stdio' &&
    server.status !== 'ready'
  )
    return { status: 'discovery required' };
  const result = await server.context(input, signal);
  const packed = port.results.pack(result, contextSource(input));
  if (!result || typeof result !== 'object' || Array.isArray(result) || !('nextCursor' in result))
    return packed;
  return { ...(packed as Record<string, JsonValue>), nextCursor: result['nextCursor']! };
}

function contextSource(input: McpContextInput): string {
  return `mcp:${input.server}/${input.action}`;
}
