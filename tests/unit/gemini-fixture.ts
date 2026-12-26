import { GeminiInteractions, GeminiLive } from '@ovh/live';
import { profileText } from '@ovh/core';
import type {
  LiveConnect,
  LiveEvent,
  LiveHttpRequest,
  LiveSocketEvents,
  ProviderVoices,
} from '@ovh/core/contracts';
import { sdpOffer } from '../conformance/live';
import { virtualTime } from './time';

/*
 * A stand-in for Google's Live Interactions API, shaped after recorded conversations: the two HTTP
 * requests, the data channel messages and the control socket that cancels an interaction.
 */

export const geminiInput: LiveConnect = {
  instructions: profileText('Speak clearly.'),
  history: [],
  providerGen: 1,
  model: 'gemini-live-1',
  voice: 'Kore',
};

export const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** The reason of a promise that has to fail. */
export const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('Expected a rejection');
    },
    (error: unknown) => error,
  );

export const google = {
  connected: { event_type: 'interaction.connected' },
  reconnect: { event_type: 'interaction.requires_reconnection' },
  status: (status: string, usage?: object) => ({
    interaction_id: 'v1_fixture',
    status,
    ...(usage ? { usage } : {}),
    event_type: 'interaction.status_update',
  }),
  audioStart: {
    event_type: 'output.audio.start',
    stream_id: 'out_0',
    mime_type: 'audio/pcm;rate=24000',
  },
  audioStop: { event_type: 'output.audio.stop', stream_id: 'out_0' },
  interrupted: { event_type: 'output.interrupted' },
  transcriptStart: (id: string, source: 'user' | 'model') => ({
    transcript_id: id,
    ...(source === 'model' ? { stream_id: 'out_0' } : {}),
    source,
    event_type: 'output.transcript.start',
  }),
  delta: (id: string, text: string, type: 'final' | 'interim' = 'final') => ({
    transcript_id: id,
    text,
    transcription_type: type,
    event_type: 'output.transcript.delta',
  }),
  transcriptStop: (id: string) => ({ transcript_id: id, event_type: 'output.transcript.stop' }),
  call: (call_id: string, name: string, args: unknown = {}) => ({
    call_id,
    name,
    arguments: args,
    event_type: 'function_call',
  }),
  cancelled: { event_type: 'interaction.cancelled' },
  completed: { event_type: 'interaction.completed' },
  error: (message: string, code = 'invalid_request') => ({
    error: { message, code },
    event_type: 'error',
  }),
};

/** A usage report as Google sends it: running totals of the whole interaction. */
export function totals(
  input: { text?: number; audio?: number },
  output: { text?: number; audio?: number },
  thoughts = 0,
) {
  const rows = (value: { text?: number; audio?: number }) =>
    Object.entries(value).map(([modality, tokens]) => ({ modality, tokens }));
  const sum = (value: { text?: number; audio?: number }) => (value.text ?? 0) + (value.audio ?? 0);
  return {
    total_tokens: sum(input) + sum(output) + thoughts,
    total_input_tokens: sum(input),
    input_tokens_by_modality: rows(input),
    total_output_tokens: sum(output),
    output_tokens_by_modality: rows(output),
    total_thought_tokens: thoughts,
  };
}

type Response = { status: number; json(): Promise<unknown>; text?(): Promise<string> };
export const ok = (body: object): Response => ({ status: 200, json: () => Promise.resolve(body) });

interface ControlSocket {
  url: string;
  events: LiveSocketEvents;
  sent: Record<string, unknown>[];
  closes: number;
}

export function geminiPorts(time = virtualTime(), voices?: ProviderVoices) {
  const requests: LiveHttpRequest[] = [];
  const sockets: ControlSocket[] = [];
  const keys: (string | Promise<string>)[] = [];
  let interactions = 0;
  let respond = (request: LiveHttpRequest): Promise<Response> =>
    Promise.resolve(
      ok(
        request.url.endsWith(':webrtc')
          ? { answer_sdp: 'answer-sdp' }
          : { id: `interaction-${++interactions}` },
      ),
    );
  let onOpen: (socket: ControlSocket) => void = () => {};
  const sessions = new GeminiInteractions(
    {
      scheduler: time.scheduler,
      voices,
      http(request) {
        requests.push(request);
        keys.push(request.authorization.secret());
        request.authorized?.();
        return respond(request);
      },
      socket({ url, authorization }) {
        keys.push(authorization.secret());
        return {
          open(events) {
            const socket: ControlSocket = { url, events, sent: [], closes: 0 };
            sockets.push(socket);
            onOpen(socket);
            return {
              send(data) {
                socket.sent.push(JSON.parse(data) as Record<string, unknown>);
                return true;
              },
              close() {
                socket.closes++;
              },
            };
          },
        };
      },
    },
    { header: 'x-goog-api-key', secret: () => 'fixture-key' },
  );
  return {
    time,
    sessions,
    requests,
    sockets,
    keys,
    respond(next: typeof respond) {
      respond = next;
    },
    onOpen(next: typeof onOpen) {
      onOpen = next;
    },
    /**
     * Google keeps an interaction for the page of a killed browser. Until then every control
     * connection is refused, afterwards the cancel is accepted.
     */
    holdFor(ms: number) {
      const until = Date.parse(time.clock.now()) + ms;
      onOpen = (socket) => {
        const reply = (value: object) => socket.events.message(JSON.stringify(value));
        time.scheduler.after(10, () => {
          socket.events.open();
          if (Date.parse(time.clock.now()) < until) {
            reply(google.error('another client is already connected'));
            socket.events.closed(1007);
            return;
          }
          reply(google.connected);
          time.scheduler.after(10, () => reply(google.cancelled));
        });
      };
    },
  };
}

export function geminiFixture(time = virtualTime(), voices?: ProviderVoices) {
  const ports = geminiPorts(time, voices);
  const live = new GeminiLive(ports.sessions, time.scheduler);
  const events: LiveEvent[] = [];
  live.subscribe((event) => events.push(event));
  const ofType = <T extends LiveEvent['type']>(type: T) =>
    events.filter((event): event is Extract<LiveEvent, { type: T }> => event.type === type);
  const connection = () => ofType('rtc.offer_requested').at(-1)?.channel?.connection ?? 0;
  const receive = (value: object, from = connection()) => {
    live.providerEvent(from, JSON.stringify(value), false);
    // A call waits briefly for others of the same step.
    if ('call_id' in value) time.advance(150);
  };
  const commands = (from = 0) =>
    events
      .slice(from)
      .flatMap((event) =>
        event.type === 'rtc.command' && event.data !== undefined
          ? [JSON.parse(event.data) as Record<string, unknown>]
          : [],
      );
  /** A connected peer that has not yet heard the ready tone. */
  const start = async (input: LiveConnect = geminiInput) => {
    live.connect(input);
    await live.negotiate(sdpOffer);
    receive(google.connected);
  };
  return {
    ...ports,
    live,
    events,
    ofType,
    connection,
    receive,
    commands,
    start,
    /** A connected call in which the caller has heard the ready tone. */
    async listen(input: LiveConnect = geminiInput) {
      await start(input);
      live.readyToneEnded();
    },
  };
}
