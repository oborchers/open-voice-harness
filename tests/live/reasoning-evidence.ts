import { encodeAudio, type AudioWelcome, type LiveSocketFactory } from '@ovh/core/contracts';
import { gptAuthorization, gptSocketOptions } from '@ovh/live';
import { liveSockets } from '../../packages/server/src/platform/provider';

const targetBackend = 'gpt-6.1-terra';

interface ProviderEvent {
  type: string;
  client_event_id?: string;
  delegation_id?: string;
  session?: {
    delegation?: { type?: string; responses?: { model?: string; reasoning?: { effort?: string } } };
  };
  event?: {
    type?: string;
    response?: { id?: string; model?: string; status?: string; reasoning?: { effort?: string } };
  };
  error?: { code?: string; client_event_id?: string; message?: string };
  delta?: string;
  usage?: { seconds?: number };
}

export function evidence() {
  const update = Promise.withResolvers<object>();
  const delegated = Promise.withResolvers<object>();
  const spoken = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const errors: NonNullable<ProviderEvent['error']>[] = [];
  let voice = '';
  let input = '';
  const providerEvents = new Set<string>();
  const responses = new Map<string, NonNullable<NonNullable<ProviderEvent['event']>['response']>>();
  let billedLiveSeconds: number | undefined;
  let updated = false;
  function observe(raw: string) {
    const next = JSON.parse(raw) as ProviderEvent;
    if (updated) providerEvents.add(next.event?.type ?? next.type);
    if (next.type === 'session.updated') {
      updated = true;
      update.resolve({
        type: next.type,
        clientEventId: next.client_event_id,
        delegation: next.session?.delegation?.type,
        ...(next.session?.delegation?.responses?.model
          ? { model: next.session.delegation.responses.model }
          : {}),
        effort: next.session?.delegation?.responses?.reasoning?.effort,
      });
    }
    if (next.type === 'error' && next.error) {
      const { code, client_event_id, message } = next.error;
      errors.push({
        ...(code && { code }),
        ...(client_event_id && { client_event_id }),
        ...(message && { message }),
      });
    }
    if (next.type === 'session.input_transcript.delta' && next.delta) input += next.delta;
    const backend = next.event?.response;
    if (updated && backend?.id && next.event?.type === 'response.created')
      responses.set(backend.id, backend);
    if (updated && next.type === 'response.event' && next.event?.type === 'response.completed') {
      const first = responses.get(backend?.id ?? '');
      const model = backend?.model ?? first?.model;
      delegated.resolve({
        type: next.event.type,
        model,
        effort: backend?.reasoning?.effort ?? first?.reasoning?.effort,
        status: backend?.status,
        matchesRequestedModel: model === targetBackend || model?.startsWith(targetBackend + '-'),
      });
    }
    if (updated && next.type === 'session.output_transcript.delta' && next.delta) {
      voice += next.delta;
      if (voice.toLowerCase().includes('forty-two') || voice.includes('42')) spoken.resolve();
    }
    if (next.type === 'session.usage.updated' || next.type === 'session.closed')
      billedLiveSeconds = next.usage?.seconds ?? billedLiveSeconds;
    if (next.type === 'session.closed') closed.resolve();
  }
  return {
    observe,
    update: update.promise,
    delegated: delegated.promise,
    spoken: spoken.promise,
    closed: closed.promise,
    report: () => ({
      errors,
      input,
      voice,
      providerEvents: [...providerEvents],
      billedLiveSeconds,
    }),
  };
}

export function connectOnce(observe: (data: string) => void): LiveSocketFactory {
  const factory = liveSockets({
    ...gptSocketOptions,
    authorization: gptAuthorization(() => process.env['OPENAI_API_KEY']!),
  });
  let opened = false;
  return {
    open(events) {
      if (opened) throw new Error('The reasoning probe allows a single provider connection');
      opened = true;
      return factory.open({
        ...events,
        message(data) {
          observe(data);
          events.message(data);
        },
      });
    },
  };
}

export function beforeDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const timeout = Promise.withResolvers<never>();
  const abort = () => timeout.reject(new Error('Probe deadline reached', { cause: signal.reason }));
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  return Promise.race([promise, timeout.promise]).finally(() =>
    signal.removeEventListener('abort', abort),
  );
}

export async function sendQuestion(
  socket: WebSocket,
  welcome: AudioWelcome,
  samples: Int16Array,
  signal: AbortSignal,
) {
  const size = 480;
  const silence = 24000;
  for (let position = 0; position < samples.length + silence; position += size) {
    signal.throwIfAborted();
    if (socket.readyState !== WebSocket.OPEN)
      throw new Error('Audio relay closed during the question');
    const frame = new Int16Array(size);
    frame.set(samples.subarray(position, position + size));
    socket.send(
      encodeAudio({
        header: {
          version: 1,
          clientGen: welcome.clientGen,
          providerGen: welcome.providerGen,
          playbackEpoch: welcome.playbackEpoch,
          segment: position / size,
          position,
          sampleRate: 24000,
          samples: size,
        },
        samples: frame,
      }),
    );
    await Bun.sleep(20);
  }
}
