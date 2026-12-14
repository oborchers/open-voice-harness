import type { McpRuntime } from '@ovh/core/contracts';

/** Bound the streamed body before the SDK collects JSON or SSE messages. */
export const mcpFetch: McpRuntime['fetch'] = async (input, init, limits) => {
  const maxBytes = limits?.maxBytes ?? 1048576;
  const idle = idleDeadline(limits?.timeoutMs ?? 30000, init?.signal);
  let response: Response;
  try {
    response = await fetch(input, {
      ...init,
      // Bun otherwise applies its own five-minute header/idle timeout.
      timeout: false,
      signal: idle.signal,
    });
  } catch (error) {
    idle.stop();
    throw error;
  }
  if (!response.body) {
    idle.stop();
    return response;
  }
  idle.touch();
  const eventStream =
    response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
    'text/event-stream';
  return boundedResponse(response, messageBound(maxBytes, eventStream), idle);
};

function idleDeadline(timeoutMs: number, signal?: AbortSignal | null) {
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    combined.removeEventListener('abort', stop);
  };
  const touch = () => {
    clearTimeout(timer);
    if (timeoutMs && !combined.aborted) {
      timer = setTimeout(
        () => controller.abort(new DOMException('MCP HTTP idle timeout', 'TimeoutError')),
        timeoutMs,
      );
      timer.unref();
    }
  };
  // The SDK can discard a response during metadata fallback without reading its body.
  combined.addEventListener('abort', stop, { once: true });
  touch();
  return { signal: combined, touch, stop };
}

function boundedResponse(
  response: Response,
  bound: (part: Uint8Array) => boolean,
  idle: ReturnType<typeof idleDeadline>,
): Response {
  const reader = response.body!.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = await reader.read().catch((error: unknown) => {
        idle.stop();
        throw error;
      });
      if (part.done) {
        idle.stop();
        controller.close();
        return;
      }
      if (!bound(part.value)) {
        idle.stop();
        await reader.cancel();
        controller.error(new Error('MCP message byte limit'));
        return;
      }
      idle.touch();
      controller.enqueue(part.value);
    },
    cancel(reason) {
      idle.stop();
      return reader.cancel(reason);
    },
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
}

function messageBound(maxBytes: number, eventStream: boolean) {
  let bytes = 0;
  let lineBytes = 0;
  let afterCr = false;
  return (chunk: Uint8Array): boolean => {
    if (!eventStream) return (bytes += chunk.byteLength) <= maxBytes;
    for (const byte of chunk) {
      if (afterCr && byte === 10) {
        afterCr = false;
        continue;
      }
      afterCr = byte === 13;
      if (byte === 13 || byte === 10) {
        if (lineBytes === 0) bytes = 0;
        lineBytes = 0;
      } else {
        lineBytes++;
      }
      if (++bytes > maxBytes) return false;
    }
    return true;
  };
}
