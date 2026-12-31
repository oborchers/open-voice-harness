/** A local HTTP MCP server over one replacement catalog. It only records what reaches it. */
import fixture from '../../fixtures/mcp-tasks.json';
import type { ReplacementServer } from './catalog';

export interface Effect {
  tool: string;
  input: Record<string, unknown>;
}
type Request = { id?: number; method: string; params?: Record<string, unknown> };

/** A task that never ends. A server with such tools speaks the July 2026 protocol. */
function working(taskId: string) {
  const time = new Date().toISOString();
  return { taskId, createdAt: time, lastUpdatedAt: time };
}

export function startMcpServer(server: ReplacementServer, effects: Effect[], requests?: string[]) {
  let tasks = 0;
  const complete = server.runs ? { resultType: 'complete' } : {};
  async function answer(method: string, params: Record<string, unknown>) {
    if (method === 'initialize')
      return {
        protocolVersion: params['protocolVersion'],
        capabilities: { tools: {} },
        serverInfo: { name: server.name, version: '1' },
      };
    if (method === 'server/discover' && server.runs)
      return {
        ...complete,
        supportedVersions: [fixture.protocolVersion],
        capabilities: { tools: {}, ...fixture.clientCapabilities },
      };
    if (method === 'tasks/get') return { ...fixture.poll, ...working(String(params['taskId'])) };
    if (method === 'tools/list') return { ...complete, tools: server.tools };
    if (method !== 'tools/call') return;
    const name = String(params['name']);
    const args = (params['arguments'] ?? {}) as Record<string, unknown>;
    effects.push({ tool: `${server.name}__${name}`, input: args });
    if (server.runs?.includes(name)) return { ...fixture.create, ...working(`task-${++tasks}`) };
    return { ...complete, content: [{ type: 'text', text: await server.answer(name, args) }] };
  }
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
      const result = await answer(call.method, call.params ?? {});
      if (result) return respond({ result });
      return respond({ error: { code: -32601, message: 'Method not found' } });
    },
  });
  return { url: `${listener.url.origin}/mcp`, stop: () => void listener.stop(true) };
}
