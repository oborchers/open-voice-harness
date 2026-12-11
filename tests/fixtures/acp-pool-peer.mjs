import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const log = process.argv[2];
const sessionId = `peer-${process.pid}`;
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
appendFileSync(log, JSON.stringify({ type: 'process', pid: process.pid }) + '\n');
let prompt;
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  if (value.method === 'initialize') send({ id: value.id, result: { protocolVersion: 1 } });
  if (value.method === 'session/new') send({ id: value.id, result: { sessionId } });
  if (value.method === 'session/prompt') {
    prompt = value.id;
    appendFileSync(log, JSON.stringify({ type: 'prompt', pid: process.pid, prompt: value.params.prompt }) + '\n');
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Output ${process.pid}` } } } });
    send({ id: 99, method: 'elicitation/create', params: { sessionId, mode: 'form', message: `Question ${process.pid}`, requestedSchema: { type: 'object', properties: {} } } });
  }
  if (value.method === 'session/cancel') send({ id: prompt, result: { stopReason: 'cancelled' } });
  else if (value.id === 99 && value.result && value.result.action !== 'cancel') send({ id: prompt, result: { stopReason: 'end_turn' } });
}
