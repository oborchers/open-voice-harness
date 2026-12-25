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

/** The SDK transports JSON-RPC and SSE. Supply July routing headers for July requests only. */
export function julyHeaders(fetch: McpRuntime['fetch']): McpRuntime['fetch'] {
  return (url, init, limits) => {
    if (typeof init?.body !== 'string') return fetch(url, init, limits);
    const request = JSON.parse(init.body) as {
      method?: string;
      params?: { _meta?: Record<string, unknown>; name?: string; taskId?: string };
    };
    if (request.params?._meta?.[versionKey] !== version || !request.method)
      return fetch(url, init, limits);
    const headers = new Headers(init.headers);
    headers.set('Mcp-Protocol-Version', version);
    headers.set('Mcp-Method', request.method);
    const name = request.params.taskId ?? request.params.name;
    if (typeof name === 'string') headers.set('Mcp-Name', headerName(name));
    return fetch(url, { ...init, headers }, limits);
  };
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
