import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

/**
 * An agent that reports which variables it was given, and then prints every value it can:
 * in its answer, in a tool call, escaped, and on stderr in two pieces. Its file name makes
 * OVH take it for Pi.
 */
const [log, agent, mode] = process.argv.slice(2);
const send = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
const sessionId = `session-${process.pid}`;
const update = (payload) => send({ method: 'session/update', params: { sessionId, update: payload } });
const variables = ['OPENROUTER_API_KEY', 'SECOND_KEY'];
const given = () => Object.fromEntries(variables.map((name) => [name, process.env[name] ?? null]));

appendFileSync(log, JSON.stringify({ agent, ...given() }) + '\n');

let held;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === 'session/prompt' && mode === 'hold') held = id;
  else if (method === 'session/cancel') send({ id: held, result: { stopReason: 'cancelled' } });
  else if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: {} });
  else if (method === 'session/new') reply({ sessionId });
  else if (method === 'session/prompt') {
    const value = process.env.OPENROUTER_API_KEY ?? 'nothing';
    process.stderr.write(`stderr ${value.slice(0, 7)}`);
    await new Promise((resume) => setTimeout(resume, 30));
    process.stderr.write(`${value.slice(7)}\n`);
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'env',
      title: `printenv ${value}`,
      status: 'completed',
      rawOutput: { [value]: value },
    });
    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `key is ${value}` },
    });
    reply({ stopReason: 'end_turn' });
  }
}
