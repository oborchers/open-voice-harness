import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Protocol, type RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  CreateTaskResultV2Schema,
  hasTaskServerCapabilityV2,
  withTaskCapabilityV2,
} from '@modelcontextprotocol/ext-tasks/core/v2';
import type { JsonValue, McpRuntime } from '@ovh/core/contracts';

export function mcpTaskReceipt(result: JsonValue) {
  const parsed = CreateTaskResultV2Schema.safeParse(result);
  return parsed.success ? parsed.data : undefined;
}

const version = '2026-07-28';
const clientInfo = { name: 'open-voice-harness', version: '0.1.0' };
const versionKey = 'io.modelcontextprotocol/protocolVersion';
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';

/** July MCP discovers capabilities before any session initialization. */
export class JulyClient extends Client {
  private capabilities: ReturnType<Client['getServerCapabilities']>;
  private info: ReturnType<Client['getServerVersion']>;
  private guidance: ReturnType<Client['getInstructions']>;
  constructor() {
    super(clientInfo);
  }
  async discover(transport: Transport, timeout: number): Promise<boolean> {
    await Protocol.prototype.connect.call(this, transport);
    const result = await this.request({ method: 'server/discover' }, ResultSchema, { timeout });
    if (
      !Array.isArray(result['supportedVersions']) ||
      !result['supportedVersions'].includes(version)
    )
      return false;
    this.capabilities =
      (result['capabilities'] as ReturnType<Client['getServerCapabilities']>) ?? {};
    this.info = result['serverInfo'] as ReturnType<Client['getServerVersion']>;
    this.guidance = result['instructions'] as ReturnType<Client['getInstructions']>;
    return true;
  }
  override getServerCapabilities() {
    return this.capabilities;
  }
  override getServerVersion() {
    return this.info;
  }
  override getInstructions() {
    return this.guidance;
  }
  get supportsTasks(): boolean {
    return hasTaskServerCapabilityV2(this.capabilities);
  }
  override request: Client['request'] = (request, schema, options) => {
    const params = request.params ?? {};
    return super.request(
      {
        ...request,
        params: {
          ...params,
          _meta: {
            [versionKey]: version,
            'io.modelcontextprotocol/clientInfo': clientInfo,
            [capabilitiesKey]: {},
            ...params._meta,
          },
        },
      },
      schema,
      options,
    );
  };
  taskRequest(method: string, params: Record<string, JsonValue>, options: RequestOptions) {
    return this.request({ method, params: withTaskCapabilityV2(params) }, ResultSchema, options);
  }
}

function headerName(value: string): string {
  if (/^[\x21-\x7e]+$/.test(value) && !value.startsWith('=?base64?')) return value;
  return `=?base64?${btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''))}?=`;
}

type Exchange = {
  id?: number;
  method?: string;
  params?: {
    _meta?: Record<string, unknown>;
    name?: string;
    taskId?: string;
    requestId?: number;
  };
};

/**
 * The SDK transports JSON-RPC and SSE for the classic protocol. Supply what July differs in: its
 * routing headers, and a cancellation that closes the request's response. A July server takes no
 * cancellation notification, so none leaves a July transport.
 */
export function julyExchange(fetch: McpRuntime['fetch']): McpRuntime['fetch'] {
  const open = new Map<number | undefined, AbortController>();
  let july = false;
  return (url, init, limits) => {
    if (typeof init?.body !== 'string') return fetch(url, init, limits);
    const request = JSON.parse(init.body) as Exchange;
    if (july && request.method === 'notifications/cancelled') {
      open.get(request.params?.requestId)?.abort();
      return Promise.resolve(new Response(null, { status: 202 }));
    }
    if (request.params?._meta?.[versionKey] !== version || !request.method)
      return fetch(url, init, limits);
    july = true;
    const headers = new Headers(init.headers);
    headers.set('Mcp-Protocol-Version', version);
    headers.set('Mcp-Method', request.method);
    const name = request.params.taskId ?? request.params.name;
    if (typeof name === 'string') headers.set('Mcp-Name', headerName(name));
    const closed = new AbortController();
    open.set(request.id, closed);
    return closable(
      (signal) => fetch(url, { ...init, headers, signal }, limits),
      init.signal ? AbortSignal.any([init.signal, closed.signal]) : closed.signal,
      closed.signal,
      () => open.delete(request.id),
    );
  };
}

/**
 * One response that can be closed on its own. After that it stays silent: the SDK has ended the
 * request already, and an error here would be recorded as a lost connection.
 */
async function closable(
  send: (signal: AbortSignal) => Promise<Response>,
  signal: AbortSignal,
  closed: AbortSignal,
  done: () => void,
): Promise<Response> {
  let response: Response;
  try {
    response = await send(signal);
  } catch (error) {
    done();
    if (closed.aborted) return new Response(null, { status: 202 });
    throw error;
  }
  if (!response.ok || !response.body) {
    done();
    return response;
  }
  const reader = response.body.getReader();
  const silent = () => new Promise<never>(() => {});
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = await reader.read().catch((error: unknown) => {
        done();
        if (closed.aborted) return undefined;
        throw error;
      });
      if (!part || closed.aborted) {
        done();
        return silent();
      }
      if (!part.done) return controller.enqueue(part.value);
      done();
      controller.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, response);
}

/** A classic stdio server keeps the same child after declining July discovery. */
export function reuseStdio(transport: Transport): Transport {
  const wrapper: Transport = {
    start: () => Promise.resolve(),
    close: () => transport.close(),
    send: (message, options) => transport.send(message, options),
  };
  transport.onclose = () => wrapper.onclose?.();
  transport.onerror = (error) => wrapper.onerror?.(error);
  transport.onmessage = (message, extra) => wrapper.onmessage?.(message, extra);
  return wrapper;
}
