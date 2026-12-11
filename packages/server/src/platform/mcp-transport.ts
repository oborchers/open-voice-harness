import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';

/** July framing is validated by ingress before reaching this transport-only adapter. */
export function mcpTransport(streaming: boolean) {
  const sdk = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: !streaming });
  const port = {
    onmessage: undefined as (() => void) | undefined,
    send(message: object, options?: { relatedRequestId: string | number }) {
      return sdk.send(JSONRPCMessageSchema.parse(message), options);
    },
    handleRequest(request: Request, parsedBody: object) {
      // 1.32.2 accepts November framing internally. External July headers were checked already.
      const headers = new Headers(request.headers);
      headers.delete('mcp-protocol-version');
      const adapted = new Request(request.url, { method: 'POST', headers, signal: request.signal });
      return sdk.handleRequest(adapted, { parsedBody });
    },
    close: () => sdk.close(),
  };
  sdk.onmessage = () => port.onmessage?.();
  return port;
}
