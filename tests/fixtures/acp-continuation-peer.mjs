import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [log, control] = process.argv.slice(2);
const sessionId = `continuation-${process.pid}`;
const record = (value) => appendFileSync(log, JSON.stringify(value) + '\n');
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
record({ type: 'process' });
let prompt;
function finish(text) {
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });
  record({ type: 'result', text });
  send({ id: prompt, result: { stopReason: 'end_turn' } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  if (value.method === 'initialize') send({ id: value.id, result: { protocolVersion: 1 } });
  if (value.method === 'session/new') send({ id: value.id, result: { sessionId } });
  if (value.method === 'session/prompt') {
    prompt = value.id;
    record({ type: 'prompt', blocks: value.params.prompt });
    if (control === 'permission') {
      send({
        id: 99,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 'test', title: 'Run project tests' },
          options: [
            { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject once', kind: 'reject_once' },
          ],
        },
      });
    } else {
      const response = await fetch(control);
      if (!response.ok) process.exit(1);
      finish(await response.text());
    }
  }
  if (value.id === 99 && !value.method) {
    record({ type: 'permission', result: value.result });
    finish(value.result?.outcome?.optionId === 'reject' ? 'Test command declined.' : 'Test command allowed.');
  }
}
