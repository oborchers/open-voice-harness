import { createInterface } from 'node:readline';
import fixture from '../mcp-tasks.json' with { type: 'json' };

const base = {
  taskId: 'research-question',
  createdAt: new Date().toISOString(),
  lastUpdatedAt: new Date().toISOString(),
};
const operationKey = 'io.github.oborchers.open-voice-harness/operationId';
const conversationKey = 'io.github.oborchers.open-voice-harness/conversationId';
function respond(method, params) {
  const meta = params._meta;
  const seen = meta.traceparent && meta[operationKey]
    ? ` [${meta[operationKey]} ${meta[conversationKey]} ${meta.traceparent}]` : '';
  if (method === 'tasks/get') globalThis.lastSeen = seen;
  if (meta['io.modelcontextprotocol/protocolVersion'] !== fixture.protocolVersion)
    throw new Error('Wrong MCP revision');
  if (method === 'server/discover') return {
    supportedVersions: [fixture.protocolVersion], capabilities: { tools: {}, ...fixture.clientCapabilities },
    resultType: 'complete',
  };
  if (method === 'tools/list') return { resultType: 'complete', tools: [{
    name: 'ask_session',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['name', 'text'],
      properties: { name: { type: 'string' }, text: { type: 'string' } },
    },
  }] };
  if (JSON.stringify(meta['io.modelcontextprotocol/clientCapabilities']) !== JSON.stringify(fixture.clientCapabilities))
    throw new Error('Missing Tasks capability');
  if (method === 'tools/call' && params.name === 'ask_session')
    return { ...base, ...fixture.create, pollIntervalMs: 120, _meta: { announcement: 'Question sent.' } };
  if (method === 'tasks/get' && params.taskId === base.taskId) return {
    ...base, ...fixture.poll, status: 'completed',
    result: { resultType: 'complete', content: [{ type: 'text', text: 'Use the debug build.' + seen }] },
  };
  throw new Error('Unsupported request');
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  try {
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result: respond(method, params) }));
  } catch (error) {
    console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: error.message } }));
  }
}
