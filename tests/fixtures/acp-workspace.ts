import { createInterface } from 'node:readline';

const send = (message: object) => process.stdout.write(JSON.stringify(message) + '\n');

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line) as {
    id: number;
    method: string;
    params: { cwd: string; sessionId: string };
  };
  if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
  if (method === 'session/new') send({ id, result: { sessionId: params.cwd } });
  if (method === 'session/prompt') {
    send({
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: JSON.stringify({
              cwd: process.cwd(),
              sessionCwd: params.sessionId,
              config: JSON.parse(process.env['CODEX_CONFIG'] ?? 'null') as unknown,
            }),
          },
        },
      },
    });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
