/** A local HTTP MCP server over one replacement catalog. It only records what reaches it. */
import type { ReplacementServer } from './catalog';

export interface Effect {
  tool: string;
  input: Record<string, unknown>;
}
type Request = { id?: number; method: string; params?: Record<string, unknown> };

export function startMcpServer(server: ReplacementServer, effects: Effect[], requests?: string[]) {
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(input) {
      if (input.method !== 'POST') return new Response(null, { status: 405 });
      const body = await input.text();
      requests?.push(`${JSON.stringify(Object.fromEntries(input.headers))} ${body}`);
      const call = JSON.parse(body) as Request;
      if (call.id === undefined) return new Response(null, { status: 202 });
      const respond = (body: object) => Response.json({ jsonrpc: '2.0', id: call.id, ...body });
      if (call.method === 'initialize')
        return respond({
          result: {
            protocolVersion: call.params?.['protocolVersion'],
            capabilities: { tools: {} },
            serverInfo: { name: server.name, version: '1' },
          },
        });
      if (call.method === 'tools/list') return respond({ result: { tools: server.tools } });
      if (call.method !== 'tools/call')
        return respond({ error: { code: -32601, message: 'Method not found' } });
      const name = String(call.params?.['name']);
      const args = (call.params?.['arguments'] ?? {}) as Record<string, unknown>;
      effects.push({ tool: `${server.name}__${name}`, input: args });
      return respond({
        result: { content: [{ type: 'text', text: await server.answer(name, args) }] },
      });
    },
  });
  return { url: `${listener.url.origin}/mcp`, stop: () => void listener.stop(true) };
}
