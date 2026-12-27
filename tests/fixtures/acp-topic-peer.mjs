import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Answers each task with one PDF result file. A prompt "wait <path>" answers once that file exists.
const [document] = process.argv.slice(2);
const sessionId = `topic-${process.pid}`;
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const block = (session, content) =>
  send({
    method: 'session/update',
    params: { sessionId: session, update: { sessionUpdate: 'agent_message_chunk', content } },
  });

async function turn(id, { sessionId: session, prompt }) {
  const [word, path] = prompt[0].text.split(' ');
  while (word === 'wait' && !existsSync(path)) await new Promise((done) => setTimeout(done, 10));
  block(session, { type: 'text', text: 'Done.' });
  if (document)
    block(session, {
      type: 'resource',
      resource: {
        uri: 'file:///agent/plan.pdf',
        mimeType: 'application/pdf',
        blob: readFileSync(document).toString('base64'),
      },
    });
  send({ id, result: { stopReason: 'end_turn' } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  else if (method === 'session/new') send({ id, result: { sessionId } });
  else if (method === 'session/load') send({ id, result: {} });
  else if (method === 'session/prompt') void turn(id, params);
}
