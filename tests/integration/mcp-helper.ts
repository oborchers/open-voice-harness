import conformance from '../fixtures/mcp-tasks.json';

export function post(
  url: string,
  method: string,
  params: Record<string, unknown> = {},
  tasks = true,
  headers: Record<string, string> = {},
  id = 1,
) {
  const name = params['name'] ?? params['taskId'];
  return fetch(url + 'mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': method,
      ...(typeof name === 'string' ? { 'Mcp-Name': name } : {}),
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': tasks ? conformance.clientCapabilities : {},
        },
      },
    }),
  });
}
interface Reply {
  result: Record<string, unknown>;
  error?: { code: number; message?: string };
}
export const rpc = async (...args: Parameters<typeof post>) =>
  (await (await post(...args)).json()) as Reply;
