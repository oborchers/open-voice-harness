import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [log] = process.argv.slice(2);
const processFolder = process.cwd();
const record = (value) => appendFileSync(log, JSON.stringify(value) + '\n');
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
const launchConfig = JSON.parse(process.env.CODEX_CONFIG ?? '{}');
let sessionId, setup, prompt;
record({ processFolder });

function complete() {
  const report = {
    processFolder,
    ...setup,
    translatedRule: launchConfig.developer_instructions,
    explicitlyTrusted: !!launchConfig.projects?.[processFolder],
    nativeRule: readFileSync('AGENTS.md', 'utf8'),
  };
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(report) } },
    },
  });
  send({ id: prompt, result: { stopReason: 'end_turn' } });
}

for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  if (value.method === 'initialize')
    send({ id: value.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (value.method === 'session/new' || value.method === 'session/load') {
    sessionId = value.params.sessionId ?? `task-${process.pid}`;
    setup = { method: value.method, sessionFolder: value.params.cwd, sessionId };
    send({ id: value.id, result: value.method === 'session/new' ? { sessionId } : {} });
  }
  if (value.method === 'session/prompt') {
    prompt = value.id;
    if (value.params.prompt.some(({ text }) => text === 'Hold for permission'))
      send({
        id: 'permission',
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 'test', title: 'Run tests', kind: 'execute', rawInput: { command: 'bun test' } },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
        },
      });
    else complete();
  }
  if (value.id === 'permission' && !value.method) complete();
}
