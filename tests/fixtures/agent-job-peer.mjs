import { createInterface } from 'node:readline';
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
let timer;
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  if (value.method === 'initialize') send({ id: value.id, result: { protocolVersion: 1 } });
  if (value.method === 'session/new') send({ id: value.id, result: { sessionId: 'offline-job' } });
  if (value.method === 'session/prompt') timer = setTimeout(() => {
    send({ method: 'session/update', params: { sessionId: 'offline-job', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Offline job result' } } } });
    send({ id: value.id, result: { stopReason: 'end_turn' } });
  }, 300);
  if (value.method === 'session/cancel') clearTimeout(timer);
}
