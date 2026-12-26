import type {
  JsonValue,
  LiveAdapterPorts,
  LiveSocketEvents,
  LiveSocketFactory,
} from '@ovh/core/contracts';
import { registerPeer, type Page } from '../fixtures/gemini-page';

export type GeminiFunctionCall = { id: string; name: string; args: JsonValue };
type FunctionResponse = {
  id: string;
  name: string;
  is_error: boolean;
  response: { output: { status: string; result: JsonValue } };
};
export type GeminiFrame = {
  /** The body that created the interaction. */
  setup?: {
    model: string;
    system_instruction?: string;
    tools?: { name: string }[];
    input?: { content: { text: string }[] }[];
  };
  event_type?: string;
  content?: { text: string }[];
  mode?: 'queue' | 'silent';
  tools?: { name: string }[];
  call_id?: string;
  name?: string;
  is_error?: boolean;
  result?: FunctionResponse['response']['output'];
};

/**
 * A stand-in for Google's Live Interactions API, shaped after recorded conversations: the two HTTP
 * requests, the data channel messages and the control socket that cancels an interaction.
 */
export function geminiPeer(
  observe?: (frame: GeminiFrame) => void,
  /** A held peer connects only once the test emits `interaction.connected`. */
  held: () => boolean = () => false,
  dropped: () => void = () => {},
) {
  const frames: GeminiFrame[] = [];
  /** The interaction of every SDP exchange, one for each peer. */
  const exchanges: string[] = [];
  const outputs = new Map<string, (response: FunctionResponse) => void>();
  const waiting: object[] = [];
  let page: Page | undefined;
  let interactions = 0;
  let transcripts = 0;
  const emit = (value: object) => {
    if (page) page.emit(value);
    else waiting.push(value);
  };
  const answer = registerPeer({
    dropped: () => dropped(),
    attach(attached) {
      page = attached;
      if (!held()) page.emit({ event_type: 'interaction.connected' });
      for (const event of waiting.splice(0)) page.emit(event);
    },
    command(data) {
      const frame = JSON.parse(data) as GeminiFrame;
      frames.push(frame);
      observe?.(frame);
      if (frame.event_type === 'interaction.cancel') emit({ event_type: 'interaction.cancelled' });
      if (frame.event_type === 'function_result')
        outputs.get(frame.call_id!)?.({
          id: frame.call_id!,
          name: frame.name!,
          is_error: frame.is_error!,
          response: { output: frame.result! },
        });
    },
  });
  const http: LiveAdapterPorts['http'] = (request) => {
    if (request.url.endsWith(':webrtc')) {
      exchanges.push(request.url.slice(request.url.lastIndexOf('/') + 1, -':webrtc'.length));
      return Promise.resolve({ status: 200, json: () => Promise.resolve({ answer_sdp: answer }) });
    }
    page = undefined;
    frames.push({ setup: request.body as NonNullable<GeminiFrame['setup']> });
    const id = `interaction-${++interactions}`;
    return Promise.resolve({ status: 200, json: () => Promise.resolve({ id }) });
  };
  const factory: LiveSocketFactory & { http: LiveAdapterPorts['http'] } = {
    http,
    open(events: LiveSocketEvents) {
      queueMicrotask(() => events.open());
      return {
        close() {},
        send(raw: string) {
          const { event_type: type } = JSON.parse(raw) as GeminiFrame;
          const reply =
            type === 'interaction.connect' ? 'interaction.connected' : 'interaction.cancelled';
          queueMicrotask(() => events.message(JSON.stringify({ event_type: reply })));
          return true;
        },
      };
    },
  };
  /** Opens one transcript. Every part that is added belongs to the same utterance. */
  function open(source: 'user' | 'model') {
    const transcript_id = `tr_${++transcripts}`;
    emit({ event_type: 'output.transcript.start', transcript_id, source });
    return {
      add: (text: string) =>
        emit({
          event_type: 'output.transcript.delta',
          transcript_id,
          transcription_type: 'final',
          text,
        }),
      stop: () => emit({ event_type: 'output.transcript.stop', transcript_id }),
    };
  }
  function transcript(source: 'user' | 'model', ...texts: string[]) {
    const utterance = open(source);
    texts.forEach(utterance.add);
    utterance.stop();
  }
  const status = (value: string, usage?: object) =>
    emit({
      event_type: 'interaction.status_update',
      status: value,
      ...(usage ? { usage } : {}),
    });
  return {
    frames,
    exchanges,
    factory,
    emit,
    status,
    /** Sound beside the messages, once the peer of the page is connected. */
    tone: (hz: number, ms: number) => page?.tone?.(hz, ms),
    hush: () => page?.hush?.(),
    /** The caller starts to speak. Google sends the words later. */
    listen: () => open('user'),
    /** What the caller said in one utterance, in one or several parts. */
    input: (...texts: string[]) => transcript('user', ...texts),
    /** The model speaks and has not finished yet. */
    say(text: string) {
      emit({ event_type: 'output.audio.start', stream_id: 'out' });
      transcript('model', text);
    },
    /** A finished spoken answer of the model. */
    answer(text: string) {
      emit({ event_type: 'output.audio.start', stream_id: 'out' });
      transcript('model', text);
      emit({ event_type: 'output.audio.stop', stream_id: 'out' });
      status('idle');
    },
    call(...calls: GeminiFunctionCall[]) {
      for (const { id, name, args } of calls)
        emit({ event_type: 'function_call', call_id: id, name, arguments: args });
      status('requires_action');
    },
    result: (id: string) => new Promise<FunctionResponse>((resolve) => outputs.set(id, resolve)),
    /** The context inputs sent to the model, oldest first. */
    inputs: (from = 0) =>
      frames
        .slice(from)
        .flatMap((frame) =>
          frame.event_type === 'input'
            ? [{ mode: frame.mode, texts: frame.content!.map(({ text }) => text) }]
            : [],
        ),
  };
}
