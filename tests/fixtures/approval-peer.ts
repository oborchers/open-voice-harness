// A real free ACP peer: repeated permissions must receive only single-use options.
import { createInterface } from 'node:readline';
const send = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
const program = process.argv[2] ?? 'bun';
let promptId = 0;
let step = 0;
const answers: unknown[] = [];
function permission() {
  send({ id: 900 + step, method: 'session/request_permission', params: {
    sessionId: 'approval-peer', toolCall: { toolCallId: String(step), title: 'Run test',
      kind: 'execute', rawInput: { command: `${program} test file-${step}` } },
    options: [{ optionId: 'once', name: 'Once', kind: 'allow_once' },
      { optionId: 'always', name: 'Always', kind: 'allow_always' }],
  } });
}
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line) as { id: number; method?: string; result?: unknown };
  if (value.method === 'initialize') send({ id: value.id, result: { protocolVersion: 1 } });
  if (value.method === 'session/new') send({ id: value.id, result: { sessionId: 'approval-peer' } });
  if (value.method === 'session/prompt') { promptId = value.id; permission(); }
  if (value.id === 900 + step && value.result) {
    answers.push(value.result);
    if (++step < 2) permission();
    else {
      send({ method: 'session/update', params: { sessionId: 'approval-peer', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(answers) },
      } } });
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
  }
}
