import { expect } from 'bun:test';
import type { JsonValue } from '@ovh/core/contracts';
import { classicDiscovery, cleanup } from './mcp-helpers';

/** A real HTTP session whose idle event stream expires independently of tools/call. */
export function recoveryPeer(options: { session?: boolean } = {}) {
  const counts = { initialize: 0, list: 0, call: 0, discover: 0, refused: 0 };
  let rejections = 0;
  let rejectionStatus = 404;
  let rejectionBody = 'Session not found';
  let closeStream: (() => void) | undefined;
  let broken = false;
  let listRejections = 0;
  let unauthorized = false;
  let dropReply = false;
  let failedReply: 'disconnect' | 'timeout' | undefined;
  let descriptors = [tool('echo')];
  let listGate: Promise<void> | undefined;
  let listStarted: (() => void) | undefined;
  let pageCycle: string[] | undefined;
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method === 'GET') {
        if (counts.initialize > 1) return new Response(null, { status: 405 });
        if (closeStream) return new Response(null, { status: 404 });
        return new Response(
          new ReadableStream({
            start(controller) {
              closeStream = () => controller.close();
              controller.enqueue(new TextEncoder().encode('retry: 10\n\n'));
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      }
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const call = (await request.json()) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string; cursor?: string };
      };
      if (unauthorized) return new Response(null, { status: 401 });
      if (call.method === 'server/discover') {
        counts.discover++;
        if (broken) return new Response(null, { status: 503 });
        return classicDiscovery(call.id!);
      }
      if (call.id === undefined) return new Response(null, { status: 202 });
      const reply = (result: unknown) =>
        Response.json(
          { jsonrpc: '2.0', id: call.id, result },
          {
            headers:
              options.session === false ? {} : { 'Mcp-Session-Id': `session-${counts.initialize}` },
          },
        );
      if (call.method === 'initialize') {
        counts.initialize++;
        return reply({
          protocolVersion: call.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'recovery-fixture', version: '1' },
        });
      }
      if (call.method === 'tools/list' && listRejections > 0) {
        listRejections--;
        return new Response(rejectionBody, { status: 404 });
      }
      if (call.method === 'tools/list') {
        counts.list++;
        listStarted?.();
        await listGate;
        return reply({
          tools: [descriptors[call.params?.cursor ? 1 : 0]].filter(Boolean),
          ...(pageCycle
            ? { nextCursor: pageCycle[(counts.list - 2) % pageCycle.length] }
            : descriptors.length > 1 && !call.params?.cursor
              ? { nextCursor: 'second' }
              : {}),
        });
      }
      if (rejections > 0) {
        rejections--;
        counts.refused++;
        return new Response(rejectionBody, { status: rejectionStatus });
      }
      counts.call++;
      if (failedReply === 'disconnect') {
        void listener.stop(true);
        return new Response(null);
      }
      if (failedReply === 'timeout') return new Response(null, { status: 202 });
      if (dropReply) {
        // The action was accepted. Only its response stream is lost.
        closeStream?.();
        return new Response('retry: 10\nid: accepted\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      return reply({ content: [{ type: 'text', text: 'delivered' }] });
    },
  });
  cleanup.push(() => void listener.stop(true));
  return {
    url: listener.url.href,
    counts,
    failReply: (mode: 'disconnect' | 'timeout') => {
      failedReply = mode;
    },
    rejectCalls: (count = 1, status = 404, body = 'Session not found') => {
      rejectionBody = body;
      rejections = count;
      rejectionStatus = status;
    },
    rejectList: () => {
      listRejections = 1;
    },
    break: () => {
      broken = true;
    },
    requireAuth: () => {
      unauthorized = true;
    },
    dropReply: () => {
      dropReply = true;
    },
    catalog: (tools: ReturnType<typeof tool>[]) => {
      descriptors = tools;
    },
    cyclePages: () => {
      pageCycle = ['first', 'second', 'first'];
    },
    holdList: (gate: Promise<void>) => {
      listGate = gate;
      const started = Promise.withResolvers<void>();
      listStarted = started.resolve;
      return started.promise;
    },
    async expire(status: () => JsonValue) {
      expect(closeStream).toBeDefined();
      closeStream!();
      const deadline = AbortSignal.timeout(2000);
      const current = () =>
        (status() as { name: string; status: string }[]).find(({ name }) => name === 'remote');
      while (current()?.status === 'ready') {
        deadline.throwIfAborted();
        await Bun.sleep(5);
      }
      expect(current()).toMatchObject({ name: 'remote', status: 'idle' });
    },
  };
}

export function tool(name: string, description = 'Fixture action') {
  return {
    name,
    description,
    inputSchema: {
      type: 'object' as const,
      properties: {},
      required: [],
      additionalProperties: false,
    },
  };
}
