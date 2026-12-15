import type { JsonValue } from '@ovh/core/contracts';

export function modelPeer(
  adapter: string,
  mode = 'tools',
  tool: { name: string; input: JsonValue } = { name: 'effect', input: { value: 'ok' } },
  beforeReply?: (requestNumber: number) => Promise<void>,
) {
  const requests: { body: { [key: string]: JsonValue }; headers: Headers; path: string }[] = [];
  let received!: () => void;
  const ready = new Promise<void>((resolve) => {
    received = resolve;
  });
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { [key: string]: JsonValue };
      requests.push({ body, headers: request.headers, path: new URL(request.url).pathname });
      received();
      const requestNumber = requests.length;
      await beforeReply?.(requestNumber);
      const replyMode = mode === 'sequence' ? (requestNumber === 1 ? 'tools' : 'stop') : mode;
      if (replyMode === 'unavailable')
        return Response.json(
          { error: { message: 'Fixture received the request, then lost the result' } },
          { status: 503, headers: { 'retry-after-ms': '1' } },
        );
      if (replyMode === 'error')
        return Response.json({ error: { message: 'fixture error' } }, { status: 401 });
      if (replyMode === 'slow')
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streams.push(controller);
              controller.enqueue(new TextEncoder().encode('{'));
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      const calls =
        replyMode === 'duplicate'
          ? ['same', 'same']
          : replyMode === 'empty'
            ? ['']
            : ['provider-owned'];
      const argument = replyMode === 'invalid' ? '{broken' : JSON.stringify(tool.input);
      const stop = replyMode === 'stop' || replyMode === 'limit' || replyMode === 'history';
      if (adapter === 'anthropic')
        return Response.json({
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          model: 'fixture',
          content: stop
            ? [
                { type: 'thinking', thinking: 'Discard private reasoning', signature: 'fixture' },
                { type: 'text', text: 'Done' },
              ]
            : [
                {
                  type: 'thinking',
                  thinking: 'Discard private reasoning',
                  signature: 'fixture-signature',
                },
                ...calls.map((id) => ({
                  type: 'tool_use',
                  id,
                  name: tool.name,
                  input: replyMode === 'invalid' ? 'broken' : tool.input,
                })),
              ],
          stop_reason: replyMode === 'limit' ? 'max_tokens' : stop ? 'end_turn' : 'tool_use',
          stop_sequence: null,
          usage: { input_tokens: 2, output_tokens: 3 },
        });
      if (body['stream'] === true)
        return chatStream({
          text: stop || replyMode === 'interrupted' || replyMode === 'unknown-finish' ? 'Done' : '',
          calls: stop || replyMode === 'interrupted' || replyMode === 'unknown-finish' ? [] : calls,
          name: tool.name,
          argument,
          finish:
            replyMode === 'interrupted'
              ? null
              : replyMode === 'unknown-finish'
                ? 'unknown'
                : replyMode === 'limit'
                  ? 'length'
                  : stop
                    ? 'stop'
                    : 'tool_calls',
          usage: replyMode !== 'usage-missing',
        });
      return Response.json({
        id: 'chat_fixture',
        object: 'chat.completion',
        created: 1,
        model: 'fixture',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: stop ? 'Done' : null,
              reasoning_content: 'Discard private reasoning',
              reasoning_details: [
                {
                  type: 'reasoning.encrypted',
                  id: 'opaque-id',
                  data: 'opaque-signed-data',
                  format: 'anthropic-claude-v1',
                  index: 0,
                },
              ],
              ...(!stop
                ? {
                    tool_calls: calls.map((id) => ({
                      id,
                      type: 'function',
                      function: { name: tool.name, arguments: argument },
                    })),
                  }
                : {}),
            },
            finish_reason: replyMode === 'limit' ? 'length' : stop ? 'stop' : 'tool_calls',
          },
        ],
        ...(replyMode === 'usage-missing'
          ? {}
          : { usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }),
      });
    },
  });
  return {
    url: server.url.origin + '/v1',
    requests,
    ready,
    close() {
      for (const stream of streams) {
        try {
          stream.close();
        } catch {
          /* Already cancelled by fetch. */
        }
      }
      void server.stop(true);
    },
  };
}

function chatStream(reply: {
  text: string;
  calls: string[];
  name: string;
  argument: string;
  finish: string | null;
  usage: boolean;
}): Response {
  const identity = {
    id: 'chat_fixture',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'fixture',
  };
  const details = {
    type: 'reasoning.encrypted',
    id: 'opaque-id',
    format: 'anthropic-claude-v1',
    index: 0,
  };
  const chunks = [
    {
      delta: {
        role: 'assistant',
        reasoning_content: 'Discard private reasoning',
        reasoning_details: [{ ...details, data: 'opaque-' }],
      },
    },
    { delta: { reasoning_details: [{ ...details, data: 'signed-data' }] } },
    ...reply.text.split('').map((content) => ({ delta: { content } })),
    ...reply.calls.flatMap((id, index) => [
      {
        delta: {
          tool_calls: [
            {
              index,
              id,
              type: 'function',
              function: { name: reply.name, arguments: reply.argument.slice(0, 3) },
            },
          ],
        },
      },
      { delta: { tool_calls: [{ index, function: { arguments: reply.argument.slice(3) } }] } },
    ]),
    ...(reply.finish ? [{ delta: {}, finish_reason: reply.finish }] : []),
  ].map((choice) => ({ ...identity, choices: [{ index: 0, finish_reason: null, ...choice }] }));
  const withUsage = reply.usage
    ? [
        ...chunks,
        {
          ...identity,
          choices: [],
          usage: {
            prompt_tokens: 2,
            completion_tokens: 3,
            total_tokens: 5,
          },
        },
      ]
    : chunks;
  return new Response(
    withUsage.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') +
      (reply.finish ? 'data: [DONE]\n\n' : ''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
