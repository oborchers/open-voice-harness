import type { HttpTool, JsonValue, ExternalEnvelope, LiveTool } from './generated';

export interface HttpRequest {
  tool: HttpTool;
  privateOrigins?: readonly string[];
  url: string;
  headers: { [key: string]: string | { secret: string; prefix?: string } };
  body?: string;
}
/** Host-only provenance, never accepted from a declaration file. */
export interface HttpDeclaration extends HttpTool {
  privateOrigins?: readonly string[];
}
export interface HttpRuntime {
  execute(request: HttpRequest, signal?: AbortSignal): Promise<JsonValue>;
  page(id: string, offset: number, length?: number): JsonValue;
}
/** Only explicitly installed HTTP tools are exposed through this MCP bridge. */
export interface HttpMcpBridge {
  definitions(): LiveTool[];
  invoke(input: {
    name: string;
    arguments: JsonValue;
    principal: string;
    correlation: string;
    signal: AbortSignal;
  }): Promise<ExternalEnvelope>;
}
