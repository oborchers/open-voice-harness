import type { LiveSocketEvents, LiveSocketFactory, JsonValue } from '@ovh/core/contracts';
export type Output = { item: { call_id: string; output: string } };
export function provider() {
  let connection!: LiveSocketEvents;
  const requests: { [key: string]: unknown }[] = [];
  const results = new Map<string, (value: Output) => void>();
  const factory: LiveSocketFactory = {
    open(events) {
      connection = events;
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const value = JSON.parse(raw) as { [key: string]: unknown };
          requests.push(value);
          if (value['type'] === 'session.start')
            events.message(
              JSON.stringify({ type: 'session.started', session: { id: 'fixture-session' } }),
            );
          if (value['type'] === 'response.item.create') {
            const result = value as Output;
            results.get(result.item.call_id)?.(result);
            results.delete(result.item.call_id);
          }
          return true;
        },
        close() {},
      };
    },
  };
  function event(value: object) {
    connection.message(
      JSON.stringify({ type: 'response.event', delegation_id: 'delegation', event: value }),
    );
  }
  function call(id: string, name: string, input: JsonValue, raw?: string) {
    event({
      type: 'response.output_item.done',
      response_id: `response_${id}`,
      item: { type: 'function_call', call_id: id, name, arguments: raw ?? JSON.stringify(input) },
    });
    event({ type: 'response.completed', response: { id: `response_${id}` } });
  }
  return {
    factory,
    requests,
    call,
    event,
    disconnect: () => connection.closed(),
    receive: (value: object) => connection.message(JSON.stringify(value)),
    result: (id: string) => new Promise<Output>((resolve) => results.set(id, resolve)),
  };
}
export async function client(url: string, cleanup: (() => void)[]) {
  const ws = new WebSocket(`${url.replace('http:', 'ws:')}v1/audio`, 'ovh.audio.v1');
  cleanup.push(() => ws.close());
  const ready = new Promise<void>((resolve, reject) => {
    ws.onmessage = ({ data }) => {
      if (typeof data === 'string' && (JSON.parse(data) as { type: string }).type === 'ready')
        resolve();
    };
    ws.onerror = () => reject(new Error('Voice client failed'));
  });
  const closed = new Promise<void>((resolve) => {
    ws.onclose = () => resolve();
  });
  await new Promise<void>((resolve) => {
    ws.onopen = () => resolve();
  });
  ws.send(JSON.stringify({ type: 'hello', version: 1, newStart: true }));
  await ready;
  return { ws, closed };
}
