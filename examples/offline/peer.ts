// Local protocol examples only. Neither mode invokes a model or another tool.
import { createInterface } from 'node:readline';
const mode = process.argv[2];
const send = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line) as {
    id?: number;
    method: string;
    params?: { protocolVersion?: string; arguments?: { text?: string }; sessionId?: string };
  };
  if (request.id === undefined) continue;
  let result: object = {};
  if (mode === 'acp') {
    if (request.method === 'initialize')
      result = { protocolVersion: 1, agentInfo: { name: 'offline-peer', version: '2.13.0' } };
    if (request.method === 'session/new') result = { sessionId: 'offline-session' };
    if (request.method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: 'offline-session',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Offline agent completed.' },
          },
        },
      });
      result = { stopReason: 'end_turn' };
    }
  } else if (mode === 'mcp') {
    if (request.method === 'initialize')
      result = {
        protocolVersion: request.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'offline-peer', version: '1' },
      };
    if (request.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'echo',
            description: 'Echo a string locally.',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
              additionalProperties: false,
            },
          },
        ],
      };
    if (request.method === 'tools/call')
      result = { content: [{ type: 'text', text: request.params?.arguments?.text ?? '' }] };
  } else throw new Error('Choose acp or mcp');
  send({ jsonrpc: '2.0', id: request.id, result });
}
