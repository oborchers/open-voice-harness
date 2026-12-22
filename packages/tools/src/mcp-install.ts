import type {
  JsonValue,
  McpContextInput,
  McpDiscoverInput,
  McpTaskCancelInput,
} from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import { mcpDefinitions } from './generated/mcp';
import type { Tools } from './registry';
import type { McpToolsPort } from './mcp-tools-port';

/** Models write arguments as text. Say what is wrong with it, so that they can repeat the call. */
function parseArguments({ name, arguments: text }: { name: string; arguments: string }): JsonValue {
  try {
    return JSON.parse(text) as JsonValue;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    throw new InputError(
      `Nothing was sent to ${name}: arguments is not valid JSON (${reason}). Check quotation marks, commas and closing brackets, then repeat the call once with one complete JSON object.`,
    );
  }
}

export function installMcpTools(tools: Tools, port: McpToolsPort): void {
  tools.registerTool(mcpDefinitions.mcp_list, () => Promise.resolve(port.list()), 'mcp:catalog');
  tools.registerTool(
    mcpDefinitions.mcp_discover,
    (input, signal) => {
      const args = input as unknown as McpDiscoverInput;
      return port.discover(args.server, signal, args.cursor ?? undefined, args.tools ?? undefined);
    },
    'mcp:catalog',
  );
  tools.registerTool(
    mcpDefinitions.mcp_call,
    (input, signal, context) => {
      const args = input as { name: string; arguments: string };
      return port.execute(args.name, parseArguments(args), signal, context);
    },
    (input, _result, dispatchSource) =>
      dispatchSource ?? port.source((input as { name: string }).name),
    (input) => {
      const args = input as { name: string; arguments: string };
      const approvalKey = port.knownRoute(args.name)?.approvalKey ?? 'mcp:unavailable';
      return { name: args.name, input: parseArguments(args), approvalKey };
    },
  );
  tools.registerTool(
    mcpDefinitions.mcp_context,
    (input, signal) => mcpContext(port, input as unknown as McpContextInput, signal),
    (input) => contextSource(input as unknown as McpContextInput),
  );
  tools.registerTool(
    mcpDefinitions.mcp_auth,
    (input, signal) => port.login((input as { server: string }).server, signal),
    'mcp:auth',
  );
  if (port.tasks) {
    const tasks = port.tasks;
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
