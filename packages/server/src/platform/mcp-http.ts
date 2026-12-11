import type { McpRuntime } from '@ovh/core/contracts';

/** Bound the streamed body before the SDK collects JSON or SSE messages. */
export const mcpFetch: McpRuntime['fetch'] = async (input, init, limits) => {
  const maxBytes = limits?.maxBytes ?? 1048576;
  const timeoutMs = limits?.timeoutMs ?? 30000;
  const response = await fetch(input, {
    ...init,
    // Bun otherwise applies its own five-minute header/idle timeout.
    timeout: false,
    signal: AbortSignal.any([
      ...(init?.signal ? [init.signal] : []),
      AbortSignal.timeout(timeoutMs),
    ]),
  });
  if (!response.body) return response;
  const reader = response.body.getReader();
  let received = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = await reader.read();
      if (part.done) {
        controller.close();
        return;
      }
      received += part.value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        controller.error(new Error('MCP response byte limit'));
        return;
      }
      controller.enqueue(part.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  const bounded = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperties(bounded, {
    url: { value: response.url },
    redirected: { value: response.redirected },
    type: { value: response.type },
  });
  return bounded;
};
