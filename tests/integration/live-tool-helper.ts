import type {
  AudioControl,
  AudioWelcome,
  LiveSocketEvents,
  LiveSocketFactory,
  JsonValue,
} from '@ovh/core/contracts';
import { answerOffers } from '../fixtures/voice-offer';
export type Output = { item: { call_id: string; output: string } };
export function provider(
  observe?: (frame: Record<string, unknown>, events: LiveSocketEvents) => void,
) {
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
          observe?.(value, events);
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
    /**
     * The provider ends the session, so the call replaces the connection. A closed sideband socket
     * alone would only reattach to the same session.
     */
    disconnect: () =>
      connection.message(JSON.stringify({ type: 'session.closed', reason: 'transport_closed' })),
    receive: (value: object) => connection.message(JSON.stringify(value)),
    result: (id: string) => new Promise<Output>((resolve) => results.set(id, resolve)),
  };
}
/** A replaced connection starts only after the browser has answered the new offer. */
export async function restarted(requests: { [key: string]: unknown }[], count = 2): Promise<void> {
  const starts = () => requests.filter(({ type }) => type === 'session.start').length;
  for (let tries = 0; starts() < count && tries < 400; tries++) await Bun.sleep(5);
  if (starts() !== count) throw new Error(`Expected ${count} provider sessions, got ${starts()}`);
}
export async function client(
  url: string,
  cleanup: (() => void)[],
  hello: Extract<AudioControl, { type: 'hello' }> = {
    type: 'hello',
    version: 1,
    newStart: true,
    capabilities: ['rtc'],
  },
) {
  const ws = new WebSocket(`${url.replace('http:', 'ws:')}v1/audio`, 'ovh.audio.v1');
  cleanup.push(() => ws.close());
  answerOffers(ws);
  let welcome: AudioWelcome | undefined;
  let generation: { [key: string]: unknown } = {};
  const ready = new Promise<void>((resolve, reject) => {
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      const message = JSON.parse(data) as { type: string; [key: string]: unknown };
      if (message.type === 'welcome') welcome = message as unknown as AudioWelcome;
      if (message.type === 'welcome' || message['reason'] === 'provider_generation') {
        const { providerGen, playbackEpoch } = message;
        generation = { clientGen: welcome?.clientGen, providerGen, playbackEpoch };
      }
      if (message.type !== 'ready') return;
      // Like the page, which reports running audio for every provider session.
      ws.send(JSON.stringify({ type: 'audio_running', ...generation }));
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
  ws.send(JSON.stringify({ capabilities: ['rtc'], ...hello }));
  await ready;
  return { ws, closed, welcome };
}

export type GeminiFunctionCall = { id: string; name: string; args: JsonValue };
type FunctionResponse = {
  id: string;
  name: string;
  scheduling: string;
  response: { output: { status: string; result: JsonValue }; error?: string };
};
type Frame = {
  setup?: object;
  contextUpdate?: { tools: { tools: { functionDeclarations: { name: string }[] }[] } };
  realtimeInput?: { text?: string };
  toolResponse?: { functionResponses: FunctionResponse[] };
  clientContent?: { turns: { parts: { text: string }[] }[]; turnComplete: boolean };
};

/** A held setup stays open until the test completes it with `emit`. */
export function geminiPeer(held: () => boolean = () => false) {
  let socket!: LiveSocketEvents;
  const frames: Frame[] = [];
  const outputs = new Map<string, (response: FunctionResponse) => void>();
  return {
    frames,
    factory: {
      open(events: LiveSocketEvents) {
        socket = events;
        queueMicrotask(() => events.open());
        return {
          close() {},
          send(raw: string) {
            const frame = JSON.parse(raw) as Frame;
            frames.push(frame);
            // gemini-live-1 rejects both, so no frame may carry them.
            if (/"role":"model"|"historyConfig"/.test(raw))
              queueMicrotask(() => events.closed(1007));
            if (frame.setup && !held())
              queueMicrotask(() => events.message('{"setupComplete":{}}'));
            for (const response of frame.toolResponse?.functionResponses ?? [])
              outputs.get(response.id)?.(response);
            return true;
          },
        };
      },
    },
    emit(value: object) {
      socket.message(JSON.stringify(value));
    },
    call(...functionCalls: GeminiFunctionCall[]) {
      socket.message(JSON.stringify({ toolCall: { functionCalls } }));
    },
    result: (id: string) => new Promise<FunctionResponse>((resolve) => outputs.set(id, resolve)),
  };
}
