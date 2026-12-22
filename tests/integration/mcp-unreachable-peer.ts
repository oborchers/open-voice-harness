import { classicDiscovery, cleanup } from './mcp-helpers';

type Fault = 'die' | 'hang' | undefined;

/** A real local server with one read-only and one writing tool that can die and return. */
export function outagePeer() {
  const received = { read_note: 0, write_note: 0, requests: 0 };
  let fault: Fault;
  let target: string | undefined;
  // Sessions are lost with the process, as on a restarted server.
  let session = 1;
  const handler = async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    received.requests++;
    const { id, method, params } = (await request.json()) as {
      id?: number;
      method: string;
      params?: { protocolVersion?: string; name?: 'read_note' | 'write_note' };
    };
    if (id === undefined) return new Response(null, { status: 202 });
    const used = request.headers.get('mcp-session-id');
    if (used && used !== `session-${session}`) return new Response(null, { status: 404 });
    const reply = (result: unknown) =>
      Response.json(
        { jsonrpc: '2.0', id, result },
        { headers: { 'Mcp-Session-Id': `session-${session}` } },
      );
    if (method === 'server/discover') return classicDiscovery(id);
    if (method === 'initialize')
      return reply({
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'outage-fixture', version: '1' },
      });
    if (method === 'ping') return reply({});
    if (method === 'tools/list')
      return reply({ tools: [tool('read_note', true), tool('write_note')] });
    received[params!.name!]++;
    if (target) return new Response(null, { status: 307, headers: { location: target } });
    if (fault === 'die') void listener.stop(true);
    if (fault) return new Promise<Response>(() => {});
    return reply({ content: [{ type: 'text', text: 'done' }] });
  };
  const serve = (port: number) => Bun.serve({ hostname: '127.0.0.1', port, fetch: handler });
  let listener = serve(0);
  const { port, href } = listener.url;
  cleanup.push(() => void listener.stop(true));
  return {
    url: href,
    received,
    stop: () => listener.stop(true),
    start: () => {
      fault = undefined;
      session++;
      listener = serve(Number(port));
    },
    /** Tool calls are taken and answered with a redirect to another server. */
    redirect: (url: string) => {
      target = url;
    },
    /** The next tool calls are accepted and never answered. 'die' also closes the server. */
    fail: (value: Fault) => {
      fault = value;
    },
  };
}

function tool(name: string, readOnly = false) {
  return {
    name,
    ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  };
}
