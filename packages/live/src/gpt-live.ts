import { gptProviderEvents } from './provider-events';
import type {
  ClientDispatcherPorts,
  AudioPacket,
  ExternalEnvelope,
  InjectionMode,
  LiveAdapter,
  LiveCapabilities,
  LiveConnect,
  LiveEvent,
  LiveSocket,
  LiveSocketFactory,
  PlaybackProgress,
  ProfileText,
  Scheduler,
} from '@ovh/core/contracts';
import { base64, number, object, startup, text } from './protocol';
import { Responses } from './responses';
import { appendContent, fitsAppend, preloadTokenizer, splitForAppend } from './gpt-injection';
import { ClientDispatcher } from './client-dispatcher';

export const gptPriceVersion = '2026-12-11';
export const gptActiveUsdPerMinute = 0.05;
export const gptLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['local'],
  detectionSettings: ['startSensitivity'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'responses',
  protocolRevision: 'live.primary.2026-12-11',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'unsupported',
  contextLimit: 128000,
  autoRollover: 'supported',
  idleCapabilities: {
    activeBilling: { currency: 'USD', perMinute: gptActiveUsdPerMinute, roundingSeconds: 1 },
    standby: 'unverified',
    speechWake: 'unverified',
    messageWake: 'unverified',
    reopen: 'supported',
    restoration: 'history',
    initializationSeconds: null,
  },
};

const transcriptEvents: readonly string[] = [
  gptProviderEvents.inputTranscriptDelta,
  gptProviderEvents.outputTranscriptDelta,
];

interface PendingInjection {
  mode: InjectionMode;
  id: string;
  remaining: number;
}

export class GptLive implements LiveAdapter {
  readonly capabilities: LiveCapabilities;
  get immediateWork(): boolean {
    return this.client?.pending ?? this.responses?.pending ?? false;
  }
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private socket: LiveSocket | undefined;
  protected ready = false;
  private active = false;
  private token = 0;
  private generation = 0;
  private position = 0;
  private segment = 0;
  private expiresAt: number | undefined;
  private injection = 0;
  private readonly injections = new Map<string, PendingInjection>();
  private responses: Responses | undefined;
  private client: ClientDispatcher | undefined;
  constructor(
    private readonly factory: LiveSocketFactory,
    private readonly scheduler?: Scheduler,
    capabilities = gptLiveCapabilities,
    private readonly clientPorts?: ClientDispatcherPorts,
  ) {
    this.capabilities = clientPorts ? { ...capabilities, toolMode: 'client' } : capabilities;
  }
  subscribe(listener: (event: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  protected emit(event: LiveEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
  connect(input: LiveConnect): void {
    if (!input.model || !input.voice || (input.delegation !== 'client' && !input.backendModel))
      throw new Error('Live model, voice and backend model are required');
    if (input.delegation === 'client' && (!this.clientPorts || !this.scheduler))
      throw new Error('Client delegation requires a dispatcher and scheduler');
    preloadTokenizer();
    this.close();
    this.generation = input.providerGen;
    this.position = 0;
    this.segment = 0;
    this.expiresAt = undefined;
    this.active = true;
    this.ready = false;
    this.injections.clear();
    const token = ++this.token;
    this.responses =
      input.delegation === 'client'
        ? undefined
        : new Responses(
            (event) => this.emit({ ...event, providerGen: this.generation }),
            (event) => this.send(event),
            this.scheduler && input.idle?.continuationTimeoutSeconds !== undefined
              ? {
                  scheduler: this.scheduler,
                  timeoutMs: input.idle.continuationTimeoutSeconds * 1000,
                  expired: () => this.error('continuation_timeout'),
                }
              : undefined,
          );
    this.client =
      input.delegation === 'client'
        ? new ClientDispatcher({
            ports: this.clientPorts!,
            scheduler: this.scheduler!,
            input,
            emit: (event) => this.emit({ ...event, providerGen: this.generation }),
            send: (event) => this.send(event),
          })
        : undefined;
    this.socket = this.factory.open({
      open: () => {
        if (token === this.token && this.active) this.send(startup(input), true);
      },
      message: (data) => {
        if (token === this.token) this.receive(data);
      },
      error: () => {
        if (token === this.token) this.error('transport_error');
      },
      closed: () => {
        if (token === this.token) this.ended('transport_closed');
      },
    });
  }
  private send(event: object | string, startup = false): void {
    if (
      (!this.ready && !startup) ||
      !this.socket?.send(typeof event === 'string' ? event : JSON.stringify(event))
    )
      this.error('provider_backpressure');
  }
  private error(code: string): void {
    this.emit({ type: 'error', providerGen: this.generation, code, message: code });
  }
  private ended(reason: string): void {
    if (!this.active && !this.ready) return;
    this.active = false;
    this.ready = false;
    this.client?.close();
    this.emit({
      type: 'closed',
      providerGen: this.generation,
      reason,
      ...(this.expiresAt !== undefined ? { expiresAt: this.expiresAt } : {}),
    });
  }
  private receive(data: string): void {
    try {
      this.event(object(JSON.parse(data)));
    } catch {
      this.error('invalid_provider_event');
    }
  }
  private event(event: { [key: string]: unknown }): void {
    const type = text(event['type']);
    if (type === gptProviderEvents.sessionClosed) {
      this.closedEvent(event);
      return;
    }
    if (!this.active) return;
    this.client?.event(event);
    if (type === gptProviderEvents.sessionStarted) {
      this.expiresAt = number(object(event['session'])['expires_at']);
      this.ready = true;
      this.emit({
        type: 'ready',
        providerGen: this.generation,
        ...(this.expiresAt !== undefined ? { expiresAt: this.expiresAt } : {}),
      });
    } else if (type === gptProviderEvents.usageUpdated) this.usage(event);
    else if (this.powerEvent(type)) return;
    else if (type === gptProviderEvents.outputAudioDelta) this.audio(text(event['delta']));
    else if (transcriptEvents.includes(type)) this.transcript(type, event);
    else if (type === gptProviderEvents.responseEvent)
      this.responses?.event(event['event'], text(event['delegation_id']));
    else if (
      type === gptProviderEvents.commentaryAppended ||
      type === gptProviderEvents.thinkingAppended
    )
      this.ack(text(event['client_event_id']));
    else if (type === 'error') this.error('provider_error');
  }
  private transcript(type: string, event: { [key: string]: unknown }): void {
    this.emit({
      type: 'transcript',
      providerGen: this.generation,
      role: type === gptProviderEvents.inputTranscriptDelta ? 'user' : 'assistant',
      text: text(event['delta']),
      ...(typeof event['event_id'] === 'string' ? { providerEventId: event['event_id'] } : {}),
      ...(typeof event['response_id'] === 'string' ? { responseId: event['response_id'] } : {}),
    });
  }
  private powerEvent(type: string): boolean {
    if (type !== gptProviderEvents.sessionPaused && type !== gptProviderEvents.sessionResumed)
      return false;
    this.emit({
      type: type === gptProviderEvents.sessionPaused ? 'paused' : 'resumed',
      providerGen: this.generation,
      observation: 'observed',
    });
    return true;
  }
  private usage(event: { [key: string]: unknown }): void {
    const window = object(event['context_window']);
    const used = number(window['used_tokens']);
    const ratio =
      number(window['usage_ratio']) ??
      (used !== undefined && this.capabilities.contextLimit
        ? used / this.capabilities.contextLimit
        : undefined);
    const seconds = number(object(event['usage'])['seconds']);
    this.emit({
      type: 'usage',
      providerGen: this.generation,
      reporting: 'cumulative',
      estimate: false,
      priceVersion: gptPriceVersion,
      ...(seconds === undefined ? {} : { seconds }),
      ...(ratio !== undefined ? { contextUsageRatio: ratio } : {}),
    });
  }
  private closedEvent(event: { [key: string]: unknown }): void {
    const seconds = number(object(event['usage'])['seconds']);
    if (seconds !== undefined)
      this.emit({
        type: 'usage',
        providerGen: this.generation,
        reporting: 'cumulative',
        seconds,
        estimate: false,
        priceVersion: gptPriceVersion,
        final: true,
      });
    this.ended(event['reason'] === 'expired' ? 'expired' : 'provider_closed');
    this.socket?.close();
  }
  private audio(audio: string): void {
    const pcm = atob(audio);
    if (!pcm.length || pcm.length % 2 || pcm.length > 48000) throw new Error('Invalid PCM');
    this.emit({
      type: 'audio',
      providerGen: this.generation,
      segment: this.segment++,
      position: this.position,
      audio,
      attribution: 'unknown',
    });
    this.position += pcm.length / 2;
  }
  sendAudio(frame: AudioPacket): boolean {
    if (!this.ready || !this.active || frame.header.providerGen !== this.generation) return false;
    if (
      !this.socket?.send(
        JSON.stringify({ type: gptProviderEvents.appendInputAudio, audio: base64(frame.samples) }),
      )
    ) {
      this.error('provider_backpressure');
      return false;
    }
    return true;
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode): void {
    if (!this.ready || !this.active) throw new Error('Provider is disconnected');
    const id = `inject_${++this.injection}`;
    const partId = (part: number) => (part === 0 ? id : `${id}_${part}`);
    const payloads = splitForAppend(typeof input === 'string' ? input : input.text, (text, part) =>
      JSON.stringify({
        type:
          mode === 'spoken' ? gptProviderEvents.appendCommentary : gptProviderEvents.appendThinking,
        event_id: partId(part),
        delegation_id: null,
        content: appendContent(input, text),
      }),
    );
    const pending = {
      mode,
      id: typeof input === 'string' ? id : input.id,
      remaining: payloads.length,
    };
    payloads.forEach((_, part) => this.injections.set(partId(part), pending));
    this.sendInjection(payloads, partId);
  }
  private sendInjection(payloads: string[], partId: (part: number) => string): void {
    try {
      for (const payload of payloads)
        if (!this.socket?.send(payload)) throw new Error('Provider rejected append');
    } catch {
      payloads.forEach((_, part) => this.injections.delete(partId(part)));
      this.error('provider_backpressure');
    }
  }
  private ack(id: string): void {
    const injection = this.injections.get(id);
    if (!injection) return;
    this.injections.delete(id);
    if (--injection.remaining !== 0) return;
    this.emit({
      type: 'injectAck',
      providerGen: this.generation,
      id: injection.id,
      mode: injection.mode,
    });
  }
  submitToolResult(
    callId: string,
    envelope: ExternalEnvelope,
    providerGen = this.generation,
  ): void {
    if (providerGen !== this.generation) return;
    if (!this.ready || !this.active) throw new Error('Provider is disconnected');
    this.responses?.result(callId, envelope);
    this.client?.result(callId, envelope);
  }
  reportPlayed(_progress: PlaybackProgress): void {
    // Primary Live has no playback-feedback command. The OVH ledger owns receipts.
  }
  cancelResponse(): void {
    // Unsupported. Local stop sends no provider command and leaves input flowing.
  }
  steer(
    instruction: ProfileText,
    context?: { interruptionId: string; responseId: string | null },
  ): boolean {
    const bytes = new TextEncoder().encode(instruction).length;
    const eventId = `steer_${++this.injection}`;
    let transportResult: 'accepted' | 'rejected' | 'unavailable' = 'unavailable';
    if (this.ready && this.active) {
      const payload = JSON.stringify({
        type: gptProviderEvents.appendInstructions,
        event_id: eventId,
        delegation_id: null,
        content: instruction,
      });
      try {
        transportResult =
          fitsAppend(payload) && this.socket?.send(payload) ? 'accepted' : 'rejected';
      } catch {
        transportResult = 'rejected';
      }
    }
    this.emit({
      type: 'steerResult',
      providerGen: this.generation,
      interruptionId: context?.interruptionId ?? null,
      responseId: context?.responseId ?? null,
      eventId,
      instruction,
      bytes,
      transportResult,
      providerAcceptance: 'unknown',
    });
    return transportResult === 'accepted';
  }
  protected suspendClient(): void {
    this.client?.suspend();
  }
  close(reason = 'close_requested'): void {
    this.responses?.close();
    this.client?.close();
    if (!this.active) return;
    this.socket?.send(JSON.stringify({ type: gptProviderEvents.closeSession }));
    this.socket?.close();
    this.ended(reason);
  }
}
