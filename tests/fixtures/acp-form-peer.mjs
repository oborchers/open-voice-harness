import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Asks each task the form of an AskUserQuestion with two questions and writes what it gets back.
const [received] = process.argv.slice(2);
const forms = JSON.parse(readFileSync(new URL('elicitation-forms.json', import.meta.url), 'utf8'));
const sessionId = `form-${process.pid}`;
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
let prompt;

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, result } = JSON.parse(line);
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  else if (method === 'session/new') send({ id, result: { sessionId } });
  else if (method === 'session/load') send({ id, result: {} });
  else if (method === 'session/prompt') {
    prompt = id;
    send({
      id: 'question',
      method: 'elicitation/create',
      params: {
        sessionId,
        mode: 'form',
        message: 'Please answer the following questions.',
        requestedSchema: forms.claudeTwo,
      },
    });
  } else if (id === 'question') {
    writeFileSync(received, JSON.stringify(result));
    send({ id: prompt, result: { stopReason: 'end_turn' } });
  }
}
