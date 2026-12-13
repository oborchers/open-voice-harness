import { version as buildVersion } from '../version';
import { McpError, object, requireTasks } from './mcp-task';

export interface McpRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params: Record<string, unknown>;
}
const version = '2026-07-28';
const classicVersions = ['2025-11-25', '2025-06-18', '2025-03-26'];
function routingName(value: string | null): string | null {
  if (!value?.startsWith('=?base64?')) return value;
  if (!value.endsWith('?=')) throw new McpError(-32020, 'Invalid encoded Mcp-Name');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(atob(value.slice(9, -2)), (char) => char.charCodeAt(0)),
    );
  } catch {
    throw new McpError(-32020, 'Invalid encoded Mcp-Name');
  }
}
/** July framing is checked here before adapting to the older SDK transport. */
export function parseMcpRequest(request: Request, body: unknown): McpRequest {
  const value = object(body);
  if (
    value['jsonrpc'] !== '2.0' ||
    !['string', 'number'].includes(typeof value['id']) ||
    typeof value['method'] !== 'string'
  )
    throw new McpError(-32600, 'Invalid JSON-RPC request');
  const params = object(value['params']);
  const july =
    request.headers.get('mcp-protocol-version') === version ||
    request.headers.has('mcp-method') ||
    object(params['_meta'])['io.modelcontextprotocol/protocolVersion'] !== undefined;
  if (!july) {
    checkClassic(request, params, value['method']);
    delete params['_meta'];
    return { jsonrpc: '2.0', id: value['id'] as string | number, method: value['method'], params };
  }
  checkMetadata(request, params, value['method']);
  const method = value['method'];
  if (method.startsWith('tasks/') || method === 'subscriptions/listen') requireTasks(params);
  const name =
    method === 'tools/call'
      ? params['name']
      : method.startsWith('tasks/')
        ? params['taskId']
        : undefined;
  if (name !== undefined && routingName(request.headers.get('mcp-name')) !== name)
    throw new McpError(-32020, 'Missing or mismatched Mcp-Name');
  return { jsonrpc: '2.0', id: value['id'] as string | number, method, params };
}
function checkClassic(request: Request, params: Record<string, unknown>, method: string): void {
  const revision = request.headers.get('mcp-protocol-version') ?? '2025-03-26';
  if (!classicVersions.includes(revision))
    throw new McpError(-32022, 'Unsupported protocol version', {
      supported: [version, ...classicVersions],
      requested: revision,
    });
  if (method === 'initialize') {
    if (
      typeof params['protocolVersion'] !== 'string' ||
      typeof params['capabilities'] !== 'object' ||
      params['capabilities'] === null ||
      Array.isArray(params['capabilities']) ||
      typeof object(params['clientInfo'])['name'] !== 'string' ||
      typeof object(params['clientInfo'])['version'] !== 'string'
    )
      throw new McpError(-32602, 'Invalid initialize parameters');
  } else if (!['ping', 'tools/list', 'tools/call'].includes(method))
    throw new McpError(-32601, 'Method not found');
}
export function classicHandshake(request: Request, body: unknown): Response | null {
  const value = object(body);
  if (
    value['jsonrpc'] === '2.0' &&
    !request.headers.has('mcp-method') &&
    object(object(value['params'])['_meta'])['io.modelcontextprotocol/protocolVersion'] ===
      undefined &&
    classicOneWay(value) &&
    classicVersions.includes(request.headers.get('mcp-protocol-version') ?? '2025-03-26')
  )
    return new Response(null, { status: 202 });
  if (value['method'] !== 'initialize') return null;
  const call = parseMcpRequest(request, body);
  const requested = String(call.params['protocolVersion']);
  return Response.json({
    jsonrpc: '2.0',
    id: call.id,
    result: {
      protocolVersion: classicVersions.includes(requested) ? requested : classicVersions[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'open-voice-harness', version: buildVersion },
    },
  });
}
function classicOneWay(value: Record<string, unknown>): boolean {
  if (typeof value['method'] === 'string') {
    if (value['id'] !== undefined) return false;
    if (
      ![
        'notifications/initialized',
        'notifications/cancelled',
        'notifications/roots/list_changed',
      ].includes(value['method'])
    )
      throw new McpError(-32601, 'Method not found');
    return true;
  }
  if (value['method'] !== undefined || !['string', 'number'].includes(typeof value['id']))
    return false;
  const error = object(value['error']);
  return (
    (value['result'] !== null &&
      typeof value['result'] === 'object' &&
      !Array.isArray(value['result'])) ||
    (typeof error['code'] === 'number' && typeof error['message'] === 'string')
  );
}
function checkMetadata(request: Request, params: Record<string, unknown>, method: string): void {
  const header = request.headers.get('mcp-protocol-version');
  const meta = object(params['_meta']);
  if (
    header === null ||
    meta['io.modelcontextprotocol/protocolVersion'] !== header ||
    request.headers.get('mcp-method') !== method
  )
    throw new McpError(-32020, 'Missing or mismatched routing headers');
  if (header !== version)
    throw new McpError(-32022, 'Unsupported protocol version', {
      supported: [version],
      requested: header,
    });
  const capabilities = meta['io.modelcontextprotocol/clientCapabilities'];
  if (capabilities === null || typeof capabilities !== 'object' || Array.isArray(capabilities))
    throw new McpError(-32602, 'Per-request clientCapabilities required');
}

export function rpcError(id: unknown, error: unknown) {
  const value =
    error instanceof McpError
      ? error
      : new McpError(-32602, error instanceof Error ? error.message : 'Invalid request');
  return {
    jsonrpc: '2.0' as const,
    ...(typeof id === 'string' || typeof id === 'number' ? { id } : {}),
    error: {
      code: value.code,
      message: value.message,
      ...(value.data ? { data: value.data } : {}),
    },
  };
}
