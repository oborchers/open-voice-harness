import { audioSpec, LiveConnectionRejected } from '@ovh/core/contracts';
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
import { base64, number, object, text } from './protocol';
import { Responses } from './responses';
import { appendContent, countAppendTokens, splitForAppend } from './gpt-injection';
import { startupContext } from './gpt-context';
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
  private contextUsed = 0;
  protected startupFrame: ReturnType<typeof startupContext>['event'] | undefined;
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
      throw new LiveConnectionRejected('Live model, voice and backend model are required');
    if (input.delegation === 'client' && (!this.clientPorts || !this.scheduler))
      throw new LiveConnectionRejected('Client delegation requires a dispatcher and scheduler');
    const context = startupContext(input, this.capabilities.contextLimit!);
    this.close();
    this.startupFrame = context.event;
    this.contextUsed = context.used;
    this.generation = input.providerGen;
    this.position = 0;
    this.segment = 0;
    this.expiresAt = undefined;
    this.active = true;
    this.ready = false;
    this.injections.clear();
    const token = ++this.token;
    const continuationSeconds = input.idle?.continuationTimeoutSeconds ?? 0;
    this.responses =
      input.delegation === 'client'
        ? undefined
        : new Responses(
            (event) => this.emit({ ...event, providerGen: this.generation }),
            (event) => this.send(event),
            this.scheduler && continuationSeconds > 0
              ? {
                  scheduler: this.scheduler,
                  timeoutMs: continuationSeconds * 1000,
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
    if (context.omitted) this.omitted('startup', context.omitted);
    this.socket = this.factory.open({
      open: () => {
        if (token === this.token && this.active) this.send(context.event, true);
      },
      message: (data) => {
        if (token === this.token) this.receive(data);
      },
      error: (failure) => {
        if (token === this.token)
          this.error(failure === 'rejected' ? 'provider_rejected' : 'transport_error');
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
    else if (type === 'error') this.providerError(event);
  }
  private providerError(event: { [key: string]: unknown }): void {
    const error = object(event['error']);
    const requestRejected = [
      'invalid_request_error',
      'authentication_error',
      'permission_error',
    ].includes(text(error['type']));
    if (!this.ready && requestRejected) this.error('provider_rejected');
    else if (!requestRejected) this.error('provider_error');
    else
      this.emit({
        type: 'error',
        providerGen: this.generation,
        code: 'provider_command_rejected',
        message: 'Provider command rejected',
      });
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
    if (used !== undefined) this.contextUsed = Math.ceil(used);
    else if (ratio !== undefined && ratio <= 1)
      this.contextUsed = Math.ceil(ratio * this.capabilities.contextLimit!);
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
    const reason = text(event['reason']);
    this.ended(reason || 'provider_closed');
    this.socket?.close();
  }
  private audio(audio: string): void {
    const pcm = atob(audio);
    if (!pcm.length || pcm.length % 2) throw new Error('Invalid PCM');
    const bytesPerPacket = audioSpec.framing.maxFrameSamples * 2;
    for (let offset = 0; offset < pcm.length; offset += bytesPerPacket) {
      const chunk = pcm.slice(offset, offset + bytesPerPacket);
      const position = this.position;
      this.position += chunk.length / 2;
      this.emit({
        type: 'audio',
        providerGen: this.generation,
        segment: this.segment++,
        position,
        audio: btoa(chunk),
        attribution: 'unknown',
      });
    }
  }
  sendAudio(frame: AudioPacket): boolean {
    if (!this.ready || !this.active || frame.header.providerGen !== this.generation) return false;
    const size = audioSpec.framing.maxFrameSamples;
    for (let offset = 0; offset < frame.samples.length; offset += size) {
      const audio = base64(frame.samples.subarray(offset, offset + size));
      if (!this.socket?.send(JSON.stringify({ type: gptProviderEvents.appendInputAudio, audio }))) {
        this.error('transport_error');
        return false;
      }
    }
    return true;
  }
  private omitted(id: string, omitted: number): void {
    this.emit({ type: 'contextOmitted', providerGen: this.generation, id, omitted });
  }
  private fitAppends(id: string, contents: string[]): boolean {
    const tokens = contents.reduce((total, content) => total + countAppendTokens(content), 0);
    if (this.contextUsed + tokens > this.capabilities.contextLimit!) {
      this.omitted(id, contents.length);
      return false;
    }
    this.contextUsed += tokens;
    return true;
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode): boolean {
    if (!this.ready || !this.active) throw new Error('Provider is disconnected');
    const id = `inject_${++this.injection}`;
    const partId = (part: number) => (part === 0 ? id : `${id}_${part}`);
    const contents = splitForAppend(typeof input === 'string' ? input : input.text, (text) =>
      appendContent(input, text),
    );
    const contextId = typeof input === 'string' ? id : input.id;
    if (!this.fitAppends(contextId, contents)) return false;
    const payloads = contents.map((content, part) =>
      JSON.stringify({
        type:
          mode === 'spoken' ? gptProviderEvents.appendCommentary : gptProviderEvents.appendThinking,
        event_id: partId(part),
        delegation_id: null,
        content,
      }),
    );
    const pending = {
      mode,
      id: contextId,
      remaining: payloads.length,
    };
    payloads.forEach((_, part) => this.injections.set(partId(part), pending));
    return this.sendInjection(payloads, partId);
  }
  private sendInjection(payloads: string[], partId: (part: number) => string): boolean {
    try {
      for (const payload of payloads)
        if (!this.socket?.send(payload)) throw new Error('Provider rejected append');
      return true;
    } catch {
      payloads.forEach((_, part) => this.injections.delete(partId(part)));
      this.error('provider_backpressure');
      return false;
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
      try {
        const contents = splitForAppend(instruction, (value) => value);
        transportResult =
          this.fitAppends(eventId, contents) &&
          contents.every((content, part) =>
            this.socket?.send(
              JSON.stringify({
                type: gptProviderEvents.appendInstructions,
                event_id: part === 0 ? eventId : `${eventId}_${part}`,
                delegation_id: null,
                content,
              }),
            ),
          )
            ? 'accepted'
            : 'rejected';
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
