import type { VoiceUsageObserver } from '@ovh/core/contracts';
import { lateAccounting, type ObserveDelegation } from './gpt-accounting';
import { GptDelegationUpdate } from './gpt-delegation-update';
import { GptToolUpdate } from './gpt-tool-update';
import { providerDiagnostic, type ProviderDiagnostic } from './provider-diagnostic';
import { gptConnectionOptions } from './adapter-settings';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import { gptProviderEvents } from './provider-events';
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
import { number, object, settledNote, text } from './protocol';
import { Responses } from './responses';
import { GptInput } from './gpt-input';
import { GptEvents } from './gpt-events';
import { startupAppends, startupContext } from './gpt-context';
import { gptLiveCapabilities, gptCallRejectedMessage } from './gpt-capabilities';
import { ClientDispatcher } from './client-dispatcher';
import { GptAudioStream } from './gpt-audio-stream';
import { GptRecording, socketForkStart } from './gpt-recording';

export { gptPriceVersion, gptActiveUsdPerMinute, gptLiveCapabilities } from './gpt-capabilities';

let connectionSequence = 0;

export class GptLive implements LiveAdapter {
  readonly capabilities: LiveCapabilities;
  get immediateWork(): boolean {
    return (
      Boolean(this.client?.pending || this.responses?.pending) ||
      this.textInput.receipts.typedPending
    );
  }
  get delegatedWork(): boolean {
    return Boolean(this.client?.working || this.responses?.working);
  }
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private socket: LiveSocket | undefined;
  protected ready = false;
  private active = false;
  private token = 0;
  private generation = 0;
  private connectionId = '';
  private readonly audioStream: GptAudioStream;
  private expiresAt: number | undefined;
  protected startupInput: LiveConnect | undefined;
  protected startupFrame: ReturnType<typeof startupContext>['event'] | undefined;
  private readonly textInput: GptInput;
  private readonly events: GptEvents;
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
    this.textInput = new GptInput(
      {
        ready: () => this.ready && this.active,
        generation: () => this.generation,
        contextLimit: () => this.capabilities.contextLimit!,
        send: (payload) => this.socket?.send(payload),
        startup: (payload) => this.send(payload),
        emit: (event) => this.emit(event),
        error: (code) => this.error(code),
        contextTokens: (tokens) => {
          if (this.recording) this.recording.contextTokens = tokens;
        },
        acknowledged: (injection) => {
          this.recording?.port.acknowledged(injection.id);
          if (injection.id === this.forkContextId) this.forkContextId = undefined;
          if (injection.typed && injection.offset !== undefined)
            this.client?.typed(injection.typed.text, injection.offset);
        },
      },
      scheduler,
    );
    this.audioStream = new GptAudioStream({
      generation: () => this.generation,
      send: (payload) => this.socket?.send(payload),
      emit: (event) => this.emit(event),
      observeSpeech: () => this.textInput.observeSpeech(),
      error: () => this.error('transport_error'),
    });
    this.events = this.createEvents();
    this.delegationUpdate = new GptDelegationUpdate(
      (event) => this.ready && (this.socket?.send(JSON.stringify(event)) ?? false),
      scheduler,
    );
    this.toolUpdate = new GptToolUpdate(
      (event) => this.socket?.send(JSON.stringify(event)) ?? false,
      scheduler,
      (error) => this.events.commandRejected(providerDiagnostic(error), ''),
    );
  }
  private createEvents(): GptEvents {
    return new GptEvents({
      generation: () => this.generation,
      active: () => this.active,
      ready: () => this.ready,
      forked: () => this.forked,
      forkContextId: () => this.forkContextId,
      model: () => this.startupInput?.model,
      contextLimit: () => this.capabilities.contextLimit,
      recording: () => this.recording,
      client: () => this.client,
      responses: () => this.responses,
      socket: () => this.socket,
      receipts: () => this.textInput.receipts,
      observeDelegation: (event) => this.delegatedUsage?.(event, this.generation),
      lateVoiceUsage: () => this.lateVoiceUsage,
      updates: () => [this.delegationUpdate, this.toolUpdate],
      emit: (event) => this.emit(event),
      error: (code, diagnostic) => this.error(code, diagnostic),
      ended: (reason) => this.ended(reason),
      started: (event) => this.started(event),
      audio: (audio) => this.audioStream.receive(audio),
      ack: (id, offset) => this.textInput.ack(id, offset),
      setContextUsed: (tokens) => this.textInput.setContextUsed(tokens),
      observeSpeech: () => this.textInput.observeSpeech(),
    });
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
    const overflow = startupAppends(input);
    const context = startupContext(input, this.capabilities.contextLimit!, overflow);

    this.close('replacing');
    this.startupInput = input;
    this.startupFrame = context.event;
    this.startupInstructions = overflow;
    this.textInput.resetContextUsed(context.used);
    this.generation = input.providerGen;
    this.connectionId = 'connection-' + ++connectionSequence;
    this.audioStream.reset(audioFormat);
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
    if (context.omitted && !recording?.source) this.textInput.omitted('startup', context.omitted);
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
        if (token === this.token) this.events.receive(data);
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
    const message =
      code === 'provider_rejected' && this.startupInput?.model === 'gpt-live-1.2'
        ? gptCallRejectedMessage
        : code;
    this.emit({ type: 'error', providerGen: this.generation, code, message, ...diagnostic });
  }
  protected forkFailed(): void {
    this.error('fork_start_failed');
  }
  private ended(reason: string): void {
    if (!this.active && !this.ready) return;
    this.active = false;
    this.ready = false;
    this.toolUpdate.close();
    this.textInput.clear();
    this.client?.close();
    this.emit({
      type: 'closed',
      providerGen: this.generation,
      reason,
      ...(this.expiresAt !== undefined ? { expiresAt: this.expiresAt } : {}),
    });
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
      this.textInput.setContextUsed(source.contextTokens);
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
    return this.textInput.sendStartupInstructions(this.startupInstructions);
  }
  protected recordingStarted(session: Record<string, unknown>): void {
    if (!this.forked && this.omittedOnFallback)
      this.textInput.omitted('startup', this.omittedOnFallback);
    this.omittedOnFallback = 0;
    this.recording?.started(session, this.forked, this.admitted);
  }
  sendAudio(frame: AudioPacket): boolean {
    if (!this.ready || !this.active || frame.header.providerGen !== this.generation) return false;
    return this.audioStream.send(frame.samples);
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode): boolean {
    return this.textInput.inject(input, mode);
  }
  sendText(input: ExternalEnvelope, reply?: ProfileText): boolean {
    return this.textInput.sendText(input, reply);
  }
  appendAssistant(
    input: ExternalEnvelope | undefined,
    answer: ExternalEnvelope,
    reply?: ProfileText,
  ): boolean {
    return this.textInput.appendAssistant(input, answer, reply);
  }
  submitToolResult(
    callId: string,
    envelope: ExternalEnvelope,
    providerGen = this.generation,
  ): void {
    if (providerGen !== this.generation) return;
    if (!this.ready || !this.active) throw new Error('Provider is disconnected');
    // Before the result, which lets the backend continue and hand its answer to the voice model.
    const note = this.responses && settledNote(envelope);
    if (note) this.textInput.settle(note);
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
    return this.textInput.steer(instruction, context);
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
