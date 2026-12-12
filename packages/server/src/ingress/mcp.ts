import { Conflict } from '@ovh/core';
import type { AgentResult, TaskId, HttpMcpBridge } from '@ovh/core/contracts';
import type { Messages } from '@ovh/core';
import { McpDispatch } from './mcp-dispatch';
import { classicHandshake, parseMcpRequest, rpcError } from './mcp-framing';
import { McpError, object } from './mcp-task';
import type { AgentJobs, JobAccess } from './mcp-jobs';
import { taskSubscription } from './mcp-subscriptions';

interface McpTransport {
  onmessage: (() => void) | undefined;
  send(message: object, options?: { relatedRequestId: string | number }): Promise<void>;
  handleRequest(request: Request, parsedBody: object): Promise<Response>;
  close(): Promise<void>;
}

/** One stateless SDK transport per POST; application task lifetime belongs to Messages. */
export class MessageMcp {
  private readonly active = new Set<() => void>();
  private readonly dispatch: McpDispatch;
  constructor(
    private readonly messages: Messages,
    private readonly transport: (streaming: boolean) => McpTransport,
    agentStatus?: (id: TaskId, principal: string) => Promise<AgentResult>,
    http?: HttpMcpBridge,
    private readonly jobs?: AgentJobs,
  ) {
    this.dispatch = new McpDispatch(messages, agentStatus, http, jobs);
  }
  async handle(request: Request, sender: string, access?: JobAccess): Promise<Response> {
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json(rpcError(null, new McpError(-32700, 'Parse error')), { status: 400 });
    }
    let call;
    try {
      const handshake = classicHandshake(request, body);
      if (handshake) return handshake;
      call = parseMcpRequest(request, body);
    } catch (error) {
      return Response.json(rpcError(object(body)['id'], error), { status: 400 });
    }
    const subscription = call.method === 'subscriptions/listen';
    const transport = this.transport(subscription);
    let unsubscribe = () => {};
    let unwatch = () => {};
    let status = 200;
    const stop = () => {
      unsubscribe();
      unwatch();
      request.signal.removeEventListener('abort', stop);
      this.active.delete(stop);
      void transport.close();
    };
    this.active.add(stop);
    request.signal.addEventListener('abort', stop, { once: true });
    transport.onmessage = () => {
      const respond = async () => {
        try {
          if (subscription) {
            unsubscribe = await taskSubscription(
              this.messages,
              call,
              sender,
              (notification) => transport.send(notification, { relatedRequestId: call.id }),
              {
                ...(this.jobs ? { jobs: this.jobs } : {}),
                ...(access ? { owner: access.owner } : {}),
              },
            );
            if (!this.active.has(stop)) unsubscribe();
            return;
          }
          const result = await this.dispatch.call(call.method, call.params, {
            sender,
            ...(access ? { access } : {}),
            key: request.headers.get('idempotency-key') ?? '',
            signal: request.signal,
            correlation: crypto.randomUUID(),
          });
          await transport.send({ jsonrpc: '2.0', id: call.id, result });
        } catch (error) {
          status =
            error instanceof Conflict
              ? 409
              : error instanceof McpError && error.code === -32601
                ? 404
                : 200;
          await transport.send(rpcError(call.id, error));
        }
      };
      void respond().catch(stop);
    };
    const response = await transport.handleRequest(request, call);
    if (!subscription || !response.headers.get('content-type')?.includes('text/event-stream')) {
      stop();
      return new Response(response.body, {
        status: response.status === 200 ? status : response.status,
        headers: response.headers,
      });
    }
    unwatch = access?.watch?.(stop) ?? (() => {});
    return this.stream(response, stop, request.signal);
  }
  private stream(response: Response, stop: () => void, signal: AbortSignal): Response {
    // A body cancellation must release the Store subscription as well as the SDK stream.
    const reader = response.body!.getReader();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          stop();
        } else controller.enqueue(chunk.value);
      },
      async cancel() {
        stop();
        await reader.cancel();
      },
    });
    if (signal.aborted) stop();
    return new Response(stream, { headers: response.headers });
  }
  close(): void {
    this.active.forEach((stop) => stop());
  }
}
