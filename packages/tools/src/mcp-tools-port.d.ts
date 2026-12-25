import type {
  JsonValue,
  McpDiscoverInput,
  McpRuntime,
  McpTaskPort,
  ToolInvocation,
  ToolExecutionContext,
} from '@ovh/core/contracts';
import type { McpClient } from './mcp-client';
import type { McpResults } from './mcp-limits';
import type { McpRecovery } from './mcp-recovery';
import type { McpRoute, McpIdempotencyDiagnostics } from './mcp-projection';
import type { McpValidation } from './mcp-validation';
import type { Tools } from './registry';

/** Shared routing state stays with the facade. Replaceable values use live accessors. */
export interface McpToolsPort {
  readonly servers: Map<string, McpClient>;
  readonly routes: Map<string, McpRoute>;
  readonly invalidated: Map<string, McpRoute>;
  readonly completeCatalogs: Set<McpClient>;
  readonly results: McpResults;
  readonly runtime: McpRuntime;
  readonly tasks: McpTaskPort | undefined;
  readonly recovery: McpRecovery;
  readonly registry: Tools | undefined;
  readonly gate: ToolInvocation | undefined;
  readonly attachmentGate: ToolInvocation | undefined;
  readonly validation: McpValidation;
  readonly idempotencyDiagnostics: McpIdempotencyDiagnostics;
  available(name: string): McpClient | undefined;
  list(): { [key: string]: JsonValue; name: string }[];
  unloaded(): string[];
  discover(
    input: McpDiscoverInput,
    signal?: AbortSignal,
    context?: ToolExecutionContext,
  ): Promise<JsonValue>;
  source(name: string): string;
  serverFor(name: string): string | undefined;
  knownRoute(name: string): McpRoute | undefined;
  complete(name: string, signal?: AbortSignal): Promise<McpRoute | undefined>;
  execute(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    context?: ToolExecutionContext,
  ): Promise<JsonValue>;
  recoverRoute(
    previous: McpRoute | undefined,
    name: string,
    signal?: AbortSignal,
  ): Promise<JsonValue | undefined>;
  login(server: string, signal?: AbortSignal): Promise<JsonValue>;
}
