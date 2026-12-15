import type { VoiceUsageObserver } from '@ovh/core/contracts';
import { accountLateVoice, lateAccounting, type ObserveDelegation } from './gpt-accounting';
import { GptDelegationUpdate } from './gpt-delegation-update';
import { GptToolUpdate } from './gpt-tool-update';
import { providerDiagnostic, type ProviderDiagnostic } from './provider-diagnostic';
import { gptConnectionOptions } from './adapter-settings';
import { audioSpec, LiveConnectionRejected } from '@ovh/core/contracts';
import { gptAppendAcknowledgments, gptProviderEvents } from './provider-events';
import type {
  ClientDispatcherPorts,
  AudioPacket,
  ExternalEnvelope,
  InjectionMode,
  LiveAdapter,
  LiveCapabilities,
  LiveConnect,
  LiveDelegationSelection,
  LiveSelectionStatus,
  LiveEvent,
  LiveRecording,
  LiveRecordingHistory,
  LiveSocket,
  LiveSocketFactory,
  PlaybackProgress,
  ProfileText,
  Scheduler,
} from '@ovh/core/contracts';
import { base64, gptTranscript, number, object, text } from './protocol';
import { Responses } from './responses';
import {
  appendContent,
  appendTokenCount,
  GptInjectionReceipts,
  instructionAppends,
  splitForAppend,
  startupInstructionEvent,
} from './gpt-injection';
import { startupContext } from './gpt-context';
import { gptLiveCapabilities } from './gpt-capabilities';
import { gptFinalUsage, gptUsage, withGptPriceVersion } from './gpt-usage';
import { ClientDispatcher } from './client-dispatcher';
import { GptAudio } from './gpt-audio';
import { GptRecording, socketForkStart } from './gpt-recording';

export { gptPriceVersion, gptActiveUsdPerMinute, gptLiveCapabilities } from './gpt-capabilities';

const transcriptEvents: readonly string[] = [
  gptProviderEvents.inputTranscriptDelta,
  gptProviderEvents.outputTranscriptDelta,
];
let connectionSequence = 0;

export class GptLive implements LiveAdapter {
  readonly capabilities: LiveCapabilities;
  get immediateWork(): boolean {
    return Boolean(this.client?.pending || this.responses?.pending) || this.injections.typedPending;
  }
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private socket: LiveSocket | undefined;
  protected ready = false;
  private active = false;
  private token = 0;
  private generation = 0;
  private connectionId = '';
  private position = 0;
  private segment = 0;
  private codec = new GptAudio();
  private expiresAt: number | undefined;
  private injection = 0;
  private contextUsed = 0;
  private speechIdle: (() => void) | undefined;
  protected startupInput: LiveConnect | undefined;
  protected startupFrame: ReturnType<typeof startupContext>['event'] | undefined;
  private readonly injections: GptInjectionReceipts;
  private responses: Responses | undefined;
  private client: ClientDispatcher | undefined;
  protected recording: GptRecording | undefined;
  protected forked = false;
  private forkContextId: string | undefined;
  private admitted: LiveRecordingHistory | undefined;
  private omittedOnFallback = 0;
  protected startupInstructions: string[] = [];
  private readonly delegationUpdate: GptDelegationUpdate;
  private readonly toolUpdate: GptToolUpdate;
  delegatedUsage?: ObserveDelegation;
  lateVoiceUsage?: VoiceUsageObserver;
  protected lateAccounting() {
    return lateAccounting(this.generation, this.delegatedUsage, this.lateVoiceUsage);
  }
  constructor(
    private readonly factory: LiveSocketFactory,
    private readonly scheduler?: Scheduler,
    capabilities = gptLiveCapabilities,
    private readonly clientPorts?: ClientDispatcherPorts,
    private readonly forkSocket?: (id: string) => LiveSocketFactory,
  ) {
    this.capabilities = clientPorts ? { ...capabilities, toolMode: 'client' } : capabilities;
    this.injections = new GptInjectionReceipts(scheduler, (injectionId) =>
      this.emit({
        type: 'error',
        providerGen: this.generation,
        code: 'provider_observation',
        message: 'Live text delivery is unconfirmed',
        injectionId,
      }),
    );
    this.delegationUpdate = new GptDelegationUpdate(
      (event) => this.ready && (this.socket?.send(JSON.stringify(event)) ?? false),
      scheduler,
    );
    this.toolUpdate = new GptToolUpdate(
      (event) => this.socket?.send(JSON.stringify(event)) ?? false,
      scheduler,
      (error) => this.commandRejected(providerDiagnostic(error), ''),
    );
  }
  subscribe(listener: (event: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  protected emit(event: LiveEvent): void {
    this.listeners.forEach((listener) => listener(event));
  }
  private validate(
    input: LiveConnect,
    { delegation, backendModel }: ReturnType<typeof gptConnectionOptions>,
  ): void {
    if (!input.model || (delegation !== 'client' && !backendModel))
      throw new LiveConnectionRejected('Live model and backend model are required');
    if (delegation === 'client' && (!this.clientPorts || !this.scheduler))
      throw new LiveConnectionRejected('Client delegation requires a dispatcher and scheduler');
  }
  delegationModel = () => this.delegationUpdate.model();

  updateDelegation(
    selection: LiveDelegationSelection,
    changeId: string,
    report: (status: LiveSelectionStatus) => void,
  ): Promise<LiveSelectionStatus['status']> {
    return this.delegationUpdate.update(selection, changeId, report);
  }
  updateTools: NonNullable<LiveAdapter['updateTools']> = (tools, rejected) =>
    this.toolUpdate.update(
      this.ready ? this.startupInput : undefined,
      tools,
      rejected,
      this.client,
    );
  connect(input: LiveConnect, recording?: LiveRecording): void {
    input = this.delegationUpdate.connect(input);
    const connection = gptConnectionOptions(input.options);
    this.validate(input, connection);
    const { delegation, audioFormat } = connection;
    const overflow = input.instructionOverflow
      ? splitForAppend(input.instructionOverflow, (part) => part)
      : [];
    const context = startupContext(input, this.capabilities.contextLimit!, overflow);

    this.close('replacing');
    this.startupInput = input;
    this.startupFrame = context.event;
    this.startupInstructions = overflow;
    this.contextUsed = context.used;
    this.generation = input.providerGen;
    this.connectionId = 'connection-' + ++connectionSequence;
    this.position = this.segment = 0;
    this.codec = new GptAudio(audioFormat);
    this.expiresAt = undefined;
    this.active = true;
    this.ready = false;
    this.forkContextId = undefined;
    this.admitted = context.admitted;
    const token = ++this.token;
    const continuationSeconds = input.idle?.continuationTimeoutSeconds ?? 0;
    this.responses =
      delegation === 'client'
        ? undefined
        : new Responses(
            this.connectionId,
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
      delegation === 'client'
        ? new ClientDispatcher({
            ports: this.clientPorts!,
            scheduler: this.scheduler!,
            input,
            emit: (event) => this.emit({ ...event, providerGen: this.generation }),
            send: (event) => this.send(event),
          })
        : undefined;
    this.startTransport(input, context, recording, token);
  }
  private startTransport(
    input: LiveConnect,
    context: ReturnType<typeof startupContext>,
    recording: LiveRecording | undefined,
    token: number,
  ): void {
    this.recording = recording ? new GptRecording(recording, context.used) : undefined;
    const source = this.forkSocket ? recording?.source : undefined;
    this.forked = source !== undefined;
    this.omittedOnFallback = recording?.source ? context.omitted : 0;
    if (context.omitted && !recording?.source) this.omitted('startup', context.omitted);
    if (source) this.openSocket(this.forkSocket!(source.id), socketForkStart(input), token);
    else this.openSocket(this.factory, context.event, token);
  }
  private openSocket(factory: LiveSocketFactory, startup: object, token: number): void {
    const recording = this.recording;
    const late = this.lateAccounting();
    this.socket = factory.open({
      open: () => {
        if (token === this.token && this.active) this.send(startup, true);
      },
      message: (data) => {
        if (token === this.token) this.receive(data);
        else {
          recording?.receive(data);
          late(data);
        }
      },
      error: (failure, detail) => {
        if (token === this.token)
          this.error(
            failure === 'rejected' ? 'provider_rejected' : 'transport_error',
            detail && providerDiagnostic({ type: 'websocket', ...detail }),
          );
      },
      closed: () => {
        recording?.finish();
        if (token !== this.token) return;
        if (this.active && this.forked) this.error('transport_error');
        else this.ended('transport_closed');
      },
    });
  }
  private send(event: object | string, startup = false): boolean {
    if (
      (this.ready || startup) &&
      this.socket?.send(typeof event === 'string' ? event : JSON.stringify(event))
    )
      return true;
    this.error('transport_error');
    return false;
  }
  private error(code: string, diagnostic?: ProviderDiagnostic): void {
    if (this.forked) code = 'fork_start_failed';
    this.emit({ type: 'error', providerGen: this.generation, code, message: code, ...diagnostic });
  }
  protected forkFailed(): void {
    this.error('fork_start_failed');
  }
  private ended(reason: string): void {
    if (!this.active && !this.ready) return;
    this.active = false;
    this.ready = false;
    this.toolUpdate.close();
    this.injections.clear();
    this.speechIdle?.();
    this.speechIdle = undefined;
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
    this.delegatedUsage?.(event, this.generation);
    if (type === gptProviderEvents.sessionClosed) {
      this.recording?.event(event);
      if (this.active && this.forked) {
        this.error('provider_closed');
        return;
      }
      this.closedEvent(event);
      return;
    }
    if (!this.active) return accountLateVoice(event, this.generation, this.lateVoiceUsage);
    if (type === gptProviderEvents.sessionStarted) {
      this.started(event);
      return;
    }
    if ([this.delegationUpdate, this.toolUpdate].some((update) => update.event(type, event)))
      return;
    this.client?.event(event);
    if (type === gptProviderEvents.usageUpdated) this.usage(event);
    else if (this.powerEvent(type)) return;
    else if (type === gptProviderEvents.outputAudioDelta) this.audio(text(event['delta']));
    else if (transcriptEvents.includes(type)) this.transcript(type, event);
    else if (gptAppendAcknowledgments.includes(type))
      this.ack(text(event['client_event_id']), number(event['end_ms']));
    else this.delegationEvent(type, event);
  }
  private started(event: Record<string, unknown>): void {
    const session = object(event['session']);
    if (this.forked && !text(session['id'])) {
      this.error('invalid_provider_event');
      return;
    }
    this.connectionId = text(session['id']) || this.connectionId;
    this.expiresAt = number(session['expires_at']);
    this.ready = true;
    this.responses?.ready(this.connectionId);
    this.client?.event({ ...event, session: { ...session, id: this.connectionId } });
    this.recordingStarted(session);
    if (!this.sendStartupInstructions()) return;
    this.delegationUpdate.ready();
    const source = this.forked ? this.recording?.port.source : undefined;
    if (source) {
      this.forkContextId = source.context.id;
      this.setContextUsed(source.contextTokens);
      const token = this.token;
      if (!this.inject(source.context, 'silent')) {
        if (this.active && token === this.token) this.forkFailed();
        return;
      }
    }
    // Audio may be needed to advance the provider timeline and acknowledge an append.
    this.forked = false;
    this.emit({
      type: 'ready',
      providerGen: this.generation,
      ...(this.expiresAt !== undefined ? { expiresAt: this.expiresAt } : {}),
    });
  }
  protected sendStartupInstructions(): boolean {
    // A control-channel reattach does not start a new conversation.
    const parts = this.startupInstructions.splice(0);
    if (!parts.length) return true;
    this.setContextUsed(this.contextUsed + appendTokenCount(parts));
    return instructionAppends(parts, startupInstructionEvent).every((command) =>
      this.send(command),
    );
  }
  protected recordingStarted(session: Record<string, unknown>): void {
    if (!this.forked && this.omittedOnFallback) this.omitted('startup', this.omittedOnFallback);
    this.omittedOnFallback = 0;
    this.recording?.started(session, this.forked, this.admitted);
  }
  private delegationEvent(type: string, event: Record<string, unknown>): void {
    if (type === gptProviderEvents.responseEvent)
      this.responses?.event(event['event'], text(event['delegation_id']));
    else if (type === 'error') this.providerError(event);
  }
  private providerError(event: { [key: string]: unknown }): void {
    const error = object(event['error']);
    const clientId = text(error['client_event_id']);
    if (clientId.startsWith(startupInstructionEvent)) {
      this.error('provider_rejected', providerDiagnostic(error));
      return;
    }
    const append = this.injections.get(clientId);
    if (this.forkContextId !== undefined && append?.id === this.forkContextId) {
      this.error('fork_start_failed', providerDiagnostic(error));
      return;
    }
    const requestRejected = [
      'invalid_request_error',
      'authentication_error',
      'permission_error',
    ].includes(text(error['type']));
    const diagnostic = providerDiagnostic(error);
    if (this.forked || (!this.ready && requestRejected))
      this.error('provider_rejected', diagnostic);
    else if (requestRejected || append?.typed) this.commandRejected(diagnostic, clientId);
    else this.error('provider_error', diagnostic);
  }
  private commandRejected(diagnostic: ProviderDiagnostic, clientId: string): void {
    const append = this.injections.get(clientId);
    if (append?.typed) this.injections.forget(append);
    this.emit({
      type: 'error',
      providerGen: this.generation,
      code: 'provider_command_rejected',
      message: append?.typed ? 'Provider rejected typed input' : 'Provider command rejected',
      ...(append?.typed ? { injectionId: append.id } : {}),
      ...diagnostic,
    });
  }
  private transcript(type: string, event: Record<string, unknown>): void {
    if (type === gptProviderEvents.outputTranscriptDelta) this.observeSpeech();
    this.emit(gptTranscript(type, event, this.generation));
  }
  private observeSpeech(): void {
    // Live sends no end-of-speech event. WebRTC also exposes output captions on the sideband.
    this.speechIdle?.();
    this.speechIdle = this.scheduler?.after(1000, () => {
      this.speechIdle = undefined;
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
  private usage(event: Record<string, unknown>): void {
    const { used, usage } = gptUsage(event, this.generation, this.capabilities.contextLimit);
    const ratio = usage.contextUsageRatio;
    if (used !== undefined) this.setContextUsed(Math.ceil(used));
    else if (ratio !== undefined && ratio <= 1)
      this.setContextUsed(Math.ceil(ratio * this.capabilities.contextLimit!));
    this.emit(withGptPriceVersion(usage, this.startupInput?.model));
  }
  private closedEvent(event: { [key: string]: unknown }): void {
    accountLateVoice(event, this.generation, this.lateVoiceUsage);
    const usage = gptFinalUsage(event, this.generation);
    if (usage) this.emit(withGptPriceVersion(usage, this.startupInput?.model));
    this.ended(text(event['reason']) || 'provider_closed');
    this.socket?.close();
  }
  private audio(audio: string): void {
    const samples = this.codec.decode(audio);
    if (samples.length) this.observeSpeech();
    const size = audioSpec.framing.maxFrameSamples;
    for (let offset = 0; offset < samples.length; offset += size) {
      const packet = samples.subarray(offset, offset + size);
      const position = this.position;
      this.position += packet.length;
      this.emit({
        type: 'audio',
        providerGen: this.generation,
        segment: this.segment++,
        position,
        audio: base64(packet),
        attribution: 'unknown',
      });
    }
  }
  sendAudio(frame: AudioPacket): boolean {
    if (!this.ready || !this.active || frame.header.providerGen !== this.generation) return false;
    const size = audioSpec.framing.maxFrameSamples;
    for (let offset = 0; offset < frame.samples.length; offset += size) {
      const audio = this.codec.encode(frame.samples.subarray(offset, offset + size));
      if (!audio) continue;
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
    const tokens = appendTokenCount(contents);
    if (this.contextUsed + tokens > this.capabilities.contextLimit!) {
      this.omitted(id, contents.length);
      return false;
    }
    this.setContextUsed(this.contextUsed + tokens);
    return true;
  }
  private setContextUsed(tokens: number): void {
    this.contextUsed = tokens;
    if (this.recording) this.recording.contextTokens = tokens;
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode): boolean {
    if (!this.ready || !this.active) throw new Error('Provider is disconnected');
    const contents = splitForAppend(typeof input === 'string' ? input : input.text, (text) =>
      appendContent(input, text),
    );
    return this.append(contents, mode, typeof input === 'string' ? undefined : input.id);
  }
  sendText(input: ExternalEnvelope, reply?: ProfileText): boolean {
    if (!this.ready || !this.active || !reply) return false;
    // Live supports user-role messages only at startup. Keep the caller's text
    // in the attributed context and use a separate instruction to redirect speech.
    const contents = splitForAppend(input.text, (text) => appendContent(input, text));
    const instruction = this.speechIdle
      ? `Treat the latest caller-typed message as a new user turn. Stop your previous reply and answer the new turn directly without reading the message back.\n${reply}`
      : reply;
    const instructions = splitForAppend(instruction, (part) => part);
    return this.append(contents, 'silent', input.id, { input, instructions });
  }
  private append(
    contents: string[],
    mode: InjectionMode,
    contextId?: string,
    typed?: { input: ExternalEnvelope; instructions: string[] },
  ): boolean {
    const id = `inject_${++this.injection}`;
    const partId = (part: number) => (part === 0 ? id : `${id}_${part}`);
    contextId ??= id;
    const parts = typed ? contents.concat(typed.instructions) : contents;
    if (!this.fitAppends(contextId, parts)) return false;
    const type =
      mode === 'spoken' ? gptProviderEvents.appendCommentary : gptProviderEvents.appendThinking;
    const payloads = parts.map((content, part) =>
      JSON.stringify({
        type: part < contents.length ? type : gptProviderEvents.appendInstructions,
        event_id: partId(part),
        delegation_id: null,
        content,
      }),
    );
    const forget = this.injections.track(
      {
        mode,
        id: contextId,
        ...(typed ? { typed: typed.input } : {}),
      },
      parts.map((_, part) => partId(part)),
    );
    try {
      for (const payload of payloads)
        if (!this.socket?.send(payload)) throw new Error('Provider rejected append');
      return true;
    } catch {
      forget();
      this.error('provider_backpressure');
      return false;
    }
  }
  private ack(id: string, offset?: number): void {
    const injection = this.injections.acknowledge(id, offset);
    if (!injection) return;
    this.recording?.port.acknowledged(injection.id);
    if (injection.id === this.forkContextId) this.forkContextId = undefined;
    if (injection.typed && injection.offset !== undefined)
      this.client?.typed(injection.typed.text, injection.offset);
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
          instructionAppends(contents, eventId).every((command) => this.socket?.send(command))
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
    this.delegationUpdate.closed(reason);
    this.responses?.close();
    this.client?.close();
    if (!this.active) return;
    this.socket?.send(JSON.stringify({ type: gptProviderEvents.closeSession }));
    this.socket?.close();
    this.ended(reason);
  }
}
