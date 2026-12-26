import type { ExternalEnvelope, JsonValue, ToolInvoker } from '@ovh/core/contracts';

export { Tools, providerSchema, canonicalSchema } from './registry';
export { builtins, definition } from './builtins';
export { builtinDefinitions } from './generated/builtins';
export { mcpDefinitions } from './generated/mcp';
/** Retained for consumers of the original synchronous contract. */
export class EmptyTools implements ToolInvoker {
  invoke(_name: string, _input: JsonValue): ExternalEnvelope {
    throw new Error('Tool is unavailable');
  }
}
export { resolveSources } from './sources';
export type { SourceLayer } from './sources';
export {
  shortSentence,
  skillCatalog,
  skillHits,
  skillSearchHint,
  skillTools,
  sourceMetadata,
  sourcePrompt,
} from './skills';
export { importCodex } from './mcp-import';
export type { McpLogin } from './mcp-oauth';
export { McpClient } from './mcp-client';
export { McpTools, qualifiedMcpName } from './mcp';
export { mcpTaskReceipt } from './mcp-july';
export { httpTools } from './http';
export { registerTaskResult } from './task-result';
