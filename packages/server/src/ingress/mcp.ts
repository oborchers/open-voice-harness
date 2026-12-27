import { backendSender, jobCredential, principal, type RequestIdentity } from './credentials';
import { Conflict } from '@ovh/core';
import type { AgentResult, TaskId, HttpMcpBridge } from '@ovh/core/contracts';
import type { Messages } from '@ovh/core';
import { McpDispatch, type SharedTools } from './mcp-dispatch';
import { classicHandshake, parseMcpRequest, rpcError, type McpRequest } from './mcp-framing';
import { McpError, object } from './mcp-task';
import { JobAccessError, type McpAccess } from './mcp-jobs';
import { mailboxCaller } from './mailbox-api';
import { taskSubscription } from './mcp-subscriptions';

interface McpTransport {
  onmessage: (() => void) | undefined;
  send(message: object, options?: { relatedRequestId: string | number }): Promise<void>;
  handleRequest(request: Request, parsedBody: object): Promise<Response>;
  close(): Promise<void>;
}

interface RequestContext {
  sender: string;
  display: string;
  access: McpAccess;
  backend?: string;
  host: string;
  /** The JSON-RPC ID. The same request sent again carries the same one. */
  request: string;
}

const expiredResponse = () =>
  Response.json({ error: 'Credential expired or revoked' }, { status: 401 });

/** One stateless SDK transport per POST; application task lifetime belongs to Messages. */
export class MessageMcp {
  private readonly active = new Set<() => void>();
  private readonly dispatch: McpDispatch;
  constructor(
    private readonly messages: Messages,
    private readonly transport: (streaming: boolean) => McpTransport,
    agentStatus?: (id: TaskId, principal: string) => Promise<AgentResult>,
    http?: HttpMcpBridge,
    private readonly shared: SharedTools = {},
  ) {
    this.dispatch = new McpDispatch(messages, agentStatus, http, shared);
  }

  async handle(
    request: Request,
    sender: string,
    access?: McpAccess,
    display = sender,
    backend?: string,
  ): Promise<Response> {
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    if (!access || access.valid?.() === false) return expiredResponse();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json(rpcError(null, new McpError(-32700, 'Parse error')), { status: 400 });
    }
    if (access.valid?.() === false) return expiredResponse();
    let call: McpRequest;
    try {
      const handshake = classicHandshake(request, body);
      if (handshake) return handshake;
      call = parseMcpRequest(request, body);
    } catch (error) {
      return Response.json(rpcError(object(body)['id'], error), { status: 400 });
    }
    return this.serve(request, call, {
      sender,
      display,
      access,
      host: request.headers.get('host') ?? '',
      request: String(call.id),
      ...(backend ? { backend } : {}),
    });
  }

  private async serve(request: Request, call: McpRequest, context: RequestContext) {
    const subscription = call.method === 'subscriptions/listen';
    const transport = this.transport(subscription);
    const lifetime = new AbortController();
    const valid = () => context.access.valid?.() !== false && !lifetime.signal.aborted;
    let unsubscribe = () => {};
    let unwatch = () => {};
    let status = 200;
    const stop = () => {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      unsubscribe();
      unwatch();
      request.signal.removeEventListener('abort', stop);
      this.active.delete(stop);
      void transport.close();
    };
    this.active.add(stop);
    request.signal.addEventListener('abort', stop, { once: true });
    unwatch = context.access.watch?.(stop) ?? (() => {});
    if (request.signal.aborted || !valid()) {
      stop();
      unwatch();
      return expiredResponse();
    }

    const send = async (value: object) => {
      if (!valid()) {
        stop();
        throw new JobAccessError(401);
      }
      await transport.send(value, { relatedRequestId: call.id });
    };
    const subscribe = async () => {
      unsubscribe = await taskSubscription(this.messages, call, context.sender, send, {
        ...(this.shared.jobs ? { jobs: this.shared.jobs } : {}),
        access: context.access,
      });
      if (!valid()) unsubscribe();
    };
    transport.onmessage = () => {
      const respond = async () => {
        try {
          if (!valid()) return;
          if (subscription) return await subscribe();
          const result = await this.dispatch.call(call.method, call.params, {
            ...context,
            key: request.headers.get('idempotency-key') ?? '',
            signal: lifetime.signal,
            correlation: crypto.randomUUID(),
          });
          await send({ jsonrpc: '2.0', id: call.id, result });
        } catch (error) {
          status = responseStatus(error);
          if (valid()) await send(rpcError(call.id, error));
        }
      };
      void respond().catch(stop);
    };
    const aborted = new Promise<Response>((resolve) => {
      lifetime.signal.addEventListener('abort', () => resolve(expiredResponse()), { once: true });
    });
    const response = await Promise.race([transport.handleRequest(request, call), aborted]).catch(
      (error: unknown) => {
        stop();
        throw error;
      },
    );
    if (!valid()) {
      stop();
      void response.body?.cancel().catch(() => {});
      return expiredResponse();
    }
    if (subscription && response.headers.get('content-type')?.includes('text/event-stream'))
      return this.stream(response, stop, valid);
    stop();
    return new Response(response.body, {
      status: response.status === 200 ? status : response.status,
      headers: response.headers,
    });
  }

  private stream(response: Response, stop: () => void, valid: () => boolean): Response {
    const reader = response.body!.getReader();
    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const chunk = await reader.read();
          if (chunk.done || !valid()) {
            controller.close();
            stop();
            await reader.cancel();
          } else controller.enqueue(chunk.value);
        },
        async cancel() {
          stop();
          await reader.cancel();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(stream, { headers: response.headers });
  }

  /** What the token of a pull agent may do in addition. */
  access(identity: RequestIdentity): McpAccess | undefined {
    if (identity.kind === 'local') return { owner: '', submit: false, loopback: true };
    const credential = jobCredential(identity);
    const caller = mailboxCaller(this.shared.mailbox, identity);
    if (!credential || !caller || caller === 'shared-sender') return credential;
    return { ...credential, mailbox: caller };
  }

  close(): void {
    this.active.forEach((stop) => stop());
  }
}

function responseStatus(error: unknown): number {
  if (error instanceof Conflict) return 409;
  if (error instanceof McpError && error.code === -32601) return 404;
  return 200;
}

export function handleMcp(mcp: MessageMcp, request: Request, identity: RequestIdentity) {
  return mcp.handle(
    request,
    principal(identity),
    mcp.access(identity),
    identity.sender,
    backendSender(identity),
  );
}
