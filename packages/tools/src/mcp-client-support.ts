import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import {
  McpError,
  ErrorCode,
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  PromptListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  CallerWord,
  ForwardedAttachment,
  JsonValue,
  McpContextInput,
  McpRuntime,
} from '@ovh/core/contracts';
import type { DiagnosticAttempt } from './mcp-diagnostic-context';
import { McpUnreachable, neverSent } from './mcp-outage';

export class McpBackoff extends Error {}

/** A direct HTTP 404 rejected a request carrying an established session ID. */
export class McpSessionRejected extends StreamableHTTPError {
  constructor() {
    super(404, 'MCP POST rejected by expired session');
  }
}

/** Preserve proof of a rejected or unsent POST apart from failure to resume an accepted response. */
export function sessionAwareFetch(fetch: McpRuntime['fetch']): McpRuntime['fetch'] {
  return async (url, init, limits) => {
    const response = await fetch(url, init, limits).catch((error: unknown) => {
      if (init?.method === 'POST' && neverSent(error))
        throw new McpUnreachable('MCP server unreachable', { cause: error });
      throw error;
    });
    if (
      response.status === 404 &&
      init?.method === 'POST' &&
      new Headers(init.headers).has('mcp-session-id')
    ) {
      await response.body?.cancel();
      throw new McpSessionRejected();
    }
    return response;
  };
}

export function rejectedSessionRequest(error: unknown): boolean {
  return error instanceof McpSessionRejected;
}

export function watchMcpCatalog(
  client: Client,
  changes: { tools: number; resources: number; prompts: number },
  onToolsChanged: () => void,
): void {
  const capabilities = client.getServerCapabilities();
  if (capabilities?.tools?.listChanged)
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changes.tools++;
      onToolsChanged();
    });
  if (capabilities?.prompts?.listChanged)
    client.setNotificationHandler(PromptListChangedNotificationSchema, () => {
      changes.prompts++;
    });
  if (capabilities?.resources?.listChanged)
    client.setNotificationHandler(ResourceListChangedNotificationSchema, () => {
      changes.resources++;
    });
  if (capabilities?.resources?.subscribe)
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, () => {
      changes.resources++;
    });
}

export function unsupportedDiscovery(error: unknown): boolean {
  if (error instanceof McpError)
    return [
      ErrorCode.MethodNotFound,
      ErrorCode.InvalidRequest,
      ErrorCode.InvalidParams,
      -32022,
    ].includes(error.code);
  return (
    error instanceof StreamableHTTPError && [400, 404, 405, 415, 422].includes(error.code ?? 0)
  );
}

export function failureReason(error: unknown): string {
  // The SDK rejects a malformed result, such as image data that is not base64.
  if (error instanceof Error && error.name === '$ZodError')
    return 'The server sent an unreadable result, such as broken image data. The action may have run.';
  // An HTTP error is an answer over a working connection.
  if (error instanceof StreamableHTTPError && (error.code ?? 0) >= 400) return `http_${error.code}`;
  return (error instanceof McpError && error.code === Number(ErrorCode.RequestTimeout)) ||
    (error instanceof Error && error.name === 'TimeoutError')
    ? 'idle_timeout'
    : 'connection_lost';
}

/** A read has no effect to lose, so its lost response is a failure that may be repeated. */
export function lostResponse(reason: string, readOnly = false): JsonValue {
  return readOnly ? { status: 'failed', reason, retryable: true } : { status: 'unknown', reason };
}

/** An answer of any kind proves that the server is back. A proxy without its server does not. */
export function answered(error: unknown): boolean {
  if (error instanceof McpError)
    return ![ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout].includes(error.code);
  if (error instanceof StreamableHTTPError) return ![502, 503, 504].includes(error.code ?? 0);
  return authError(error) || (error instanceof Error && error.name === '$ZodError');
}

export function authError(error: unknown): boolean {
  return (
    error instanceof UnauthorizedError ||
    (error instanceof StreamableHTTPError && error.code === 401)
  );
}

export function sessionExpired(error: unknown, transport: Transport): boolean {
  return (
    error instanceof StreamableHTTPError &&
    error.code === 404 &&
    transport instanceof StreamableHTTPClientTransport &&
    transport.sessionId !== undefined
  );
}

function promptRequest(client: Client, input: McpContextInput, options: RequestOptions) {
  if (!client.getServerCapabilities()?.prompts) return { status: 'unsupported' };
  if (input.action === 'prompts')
    return client.listPrompts(input.cursor === undefined ? {} : { cursor: input.cursor }, options);
  if (!input.target) throw new McpError(ErrorCode.InvalidParams, 'MCP prompt name required');
  return client.getPrompt({ name: input.target, ...promptArguments(input.arguments) }, options);
}

function promptArguments(value: string | undefined): { arguments?: Record<string, string> } {
  if (value === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'MCP prompt arguments must be JSON');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((item) => typeof item === 'string')
  )
    throw new McpError(ErrorCode.InvalidParams, 'MCP prompt arguments must be string values');
  return { arguments: parsed as Record<string, string> };
}

export async function contextRequest(
  client: Client,
  input: McpContextInput,
  options: RequestOptions,
): Promise<unknown> {
  const capabilities = client.getServerCapabilities();
  const cursor = input.cursor === undefined ? {} : { cursor: input.cursor };
  const target = input.target;
  if (input.action === 'prompts' || input.action === 'prompt')
    return promptRequest(client, input, options);
  if (!capabilities?.resources) return { status: 'unsupported' };
  if (input.action === 'resources') return client.listResources(cursor, options);
  if (input.action === 'templates') return client.listResourceTemplates(cursor, options);
  if (!target) throw new McpError(ErrorCode.InvalidParams, 'MCP resource URI required');
  if (input.action === 'resource') return client.readResource({ uri: target }, options);
  if (!capabilities.resources.subscribe) return { status: 'unsupported' };
  if (input.action === 'subscribe') await client.subscribeResource({ uri: target }, options);
  else await client.unsubscribeResource({ uri: target }, options);
  return { status: 'ready' };
}

export async function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([work, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/**
 * The last synchronous step before a request leaves. It asks to hand the call over and starts
 * the request in the same turn. Only then can an observer see the dispatch, so no provider event
 * can fall between the hand-over and the SDK call.
 */
export function handOff<T>(
  options: DispatchOptions | undefined,
  signal: AbortSignal | undefined,
  send: () => T,
): T {
  if (options?.handOver && !options.handOver()) {
    signal?.throwIfAborted();
    throw new DOMException('MCP call abandoned before dispatch', 'AbortError');
  }
  const request = send();
  options?.dispatched?.();
  return request;
}

/** Who owns a request: the original call and the conversation that started it. */
export interface CallScope {
  callId?: string | undefined;
  /** Public conv_ ID of the conversation that owns the call. */
  conversationId?: string | undefined;
  /** The user's recent attachments, read only for a server with diagnostic context. */
  attachments?: (() => ForwardedAttachment[]) | undefined;
  /** What the user last said or typed, sent with tools/call to the same servers. */
  callerWords?: (() => CallerWord[]) | undefined;
}

/** The ownership part of a tool context. */
export function ownership({ conversationId, attachments, callerWords }: CallScope): CallScope {
  return { conversationId, attachments, callerWords };
}

export interface DispatchOptions extends CallScope {
  /** The tool declares `readOnlyHint`. */
  readOnly?: boolean | undefined;
  attempt?: DiagnosticAttempt | undefined;
  dispatched?: () => void;
  handOver?: (() => boolean) | undefined;
  dispatching?: (tasks: boolean, account: string | undefined) => JsonValue | void;
}
