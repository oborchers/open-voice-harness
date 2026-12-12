import type { JsonValue } from '@ovh/core/contracts';

const response = { id: 'resp_fixture', created_at: 1, model: 'gpt-5.1' };
const usage = { input_tokens: 2, output_tokens: 3, total_tokens: 5 };
const message = { type: 'message', id: 'msg_fixture', role: 'assistant' };
const reasoning = {
  type: 'reasoning',
  id: 'rs_fixture',
  summary: [],
  encrypted_content: 'encrypted',
};

export function responsesPeer(
  options: {
    tool?: string;
    input?: string;
    end?: 'disconnect' | 'incomplete' | 'incomplete-call';
  } = {},
) {
  const requests: { body: Record<string, JsonValue>; path: string; headers: Headers }[] = [];
  const release = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, JsonValue>;
      requests.push({ body, path: new URL(request.url).pathname, headers: request.headers });
      const tool = requests.length === 1 ? options.tool : undefined;
      const call = {
        type: 'function_call',
        id: 'fc_fixture',
        call_id: 'call_fixture',
        name: tool,
        arguments: options.input ?? '{"value":"ok"}',
        status: options.end === 'incomplete-call' ? 'incomplete' : 'completed',
      };
      const text = tool ? 'Before tool' : 'Answer complete';
      const output = [
        reasoning,
        { ...message, content: [{ type: 'output_text', text, annotations: [] }] },
        ...(tool ? [call] : []),
      ];
      if (!body['stream'])
        return Response.json({ ...response, output, usage, status: 'completed' });
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(stream) {
            const encoder = new TextEncoder();
            let sequence = 0;
            const emit = (type: string, value: object) =>
              stream.enqueue(
                encoder.encode(
                  'data: ' +
                    JSON.stringify({
                      type,
                      sequence_number: sequence++,
                      ...value,
                    }) +
                    '\n\n',
                ),
              );
            emit('response.created', { response });
            emit('response.output_item.added', { output_index: 0, item: reasoning });
            emit('response.output_item.done', { output_index: 0, item: reasoning });
            emit('response.output_item.added', { output_index: 1, item: message });
            emit('response.output_text.delta', {
              output_index: 1,
              item_id: message.id,
              delta: text.slice(0, 6),
            });
            if (tool) {
              emit('response.output_item.added', {
                output_index: 2,
                item: { ...call, arguments: '' },
              });
              emit('response.function_call_arguments.delta', {
                output_index: 2,
                item_id: call.id,
                delta: call.arguments.slice(0, 3),
              });
            }
            await release.promise;
            try {
              emit('response.output_text.delta', {
                output_index: 1,
                item_id: message.id,
                delta: text.slice(6),
              });
              emit('response.output_item.done', { output_index: 1, item: message });
              if (tool) {
                emit('response.function_call_arguments.delta', {
                  output_index: 2,
                  item_id: call.id,
                  delta: call.arguments.slice(3),
                });
                emit('response.output_item.done', { output_index: 2, item: call });
              }
              if (options.end !== 'disconnect') {
                const incomplete = options.end === 'incomplete';
                emit(incomplete ? 'response.incomplete' : 'response.completed', {
                  response: {
                    ...response,
                    usage,
                    ...(incomplete ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
                  },
                });
              }
              stream.close();
            } catch {
              // Aborting a request can close the fixture before it is released.
            }
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return {
    url: server.url.origin + '/v1',
    requests,
    release: () => release.resolve(),
    close() {
      release.resolve();
      void server.stop(true);
    },
  };
}
