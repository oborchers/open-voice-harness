import type { JsonValue } from '@ovh/core/contracts';

export function modelPeer(adapter: string, mode = 'tools') {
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
      if (mode === 'error')
        return Response.json({ error: { message: 'fixture error' } }, { status: 500 });
      if (mode === 'slow')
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
        mode === 'duplicate' ? ['same', 'same'] : mode === 'empty' ? [''] : ['provider-owned'];
      const argument = mode === 'invalid' ? '{broken' : '{"value":"ok"}';
      const stop = mode === 'stop' || mode === 'limit' || mode === 'history';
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
            : calls.map((id) => ({
                type: 'tool_use',
                id,
                name: 'effect',
                input: mode === 'invalid' ? 'broken' : { value: 'ok' },
              })),
          stop_reason: mode === 'limit' ? 'max_tokens' : stop ? 'end_turn' : 'tool_use',
          stop_sequence: null,
          usage: { input_tokens: 2, output_tokens: 3 },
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
              ...(!stop
                ? {
                    tool_calls: calls.map((id) => ({
                      id,
                      type: 'function',
                      function: { name: 'effect', arguments: argument },
                    })),
                  }
                : {}),
            },
            finish_reason: mode === 'limit' ? 'length' : stop ? 'stop' : 'tool_calls',
          },
        ],
        ...(mode === 'usage-missing'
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
