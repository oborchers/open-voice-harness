import { providerDiagnostic } from './provider-diagnostic';
import { gptConnectionOptions } from './adapter-settings';
import { LiveConnectionRejected, retryDelay } from '@ovh/core/contracts';
import { gptProviderEvents } from './provider-events';
import type {
  ClientDispatcherPorts,
  LiveCapabilities,
  LiveConnect,
  LiveEvent,
  LiveRecording,
  LiveSocket,
  LiveSocketEvents,
  Scheduler,
  WebRtcProvider,
  ExternalEnvelope,
  Digest,
  IdleConfig,
} from '@ovh/core/contracts';
import { GptLive, gptLiveCapabilities } from './gpt-live';
import { object, text, voiceOutput } from './protocol';
import { startupInstructionEvent } from './gpt-injection';
import { startupContext } from './gpt-context';
import { mediaForkConfig, webRtcClient } from './gpt-recording';

type MediaSession = Awaited<ReturnType<WebRtcProvider['create']>>;
export const webRtcStandbyUsdPerMinute = 0.02;
export const webRtcCapabilities: LiveCapabilities = {
  ...gptLiveCapabilities,
  protocolRevision: 'live.webrtc.2026-12-11',
  idleCapabilities: {
    ...gptLiveCapabilities.idleCapabilities!,
    standby: 'supported',
    standbyBilling: { currency: 'USD', perMinute: webRtcStandbyUsdPerMinute, roundingSeconds: 1 },
    standbyTimeoutSeconds: { min: 5, max: 60 },
    speechWake: 'supported',
    messageWake: 'unverified',
    microphoneRequired: true,
    initializationSeconds: 15,
  },
};

/** Server-only control path. Media travels between the browser and the provider. */
export class GptWebRtc extends GptLive {
  private input: LiveConnect | undefined;
  private readonly bridge: {
    socket?: LiveSocket | undefined;
    callbacks?: LiveSocketEvents | undefined;
  };
  private get attachment(): LiveSocket | undefined {
    return this.bridge.socket;
  }
  private set attachment(socket: LiveSocket | undefined) {
    this.bridge.socket = socket;
  }
  private session: MediaSession | undefined;
  private get callbacks(): LiveSocketEvents | undefined {
    return this.bridge.callbacks;
  }
  private set callbacks(events: LiveSocketEvents | undefined) {
    this.bridge.callbacks = events;
  }
  private revision = 0;
  private epoch = 0;
  private negotiating = false;
  private reconnectAttempts = 0;
  private abort: AbortController | undefined;
  private cancelWait: (() => void) | undefined;
  private cancelReplay: (() => void) | undefined;
  private replaying = false;
  private readonly recent = new Set<string>();
  private replayFingerprints = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly results = new Map<string, ExternalEnvelope>();
  constructor(
    private readonly provider: WebRtcProvider,
    private readonly timers: Scheduler,
    private readonly digest: Digest,
    private readonly reattachDelayMs = 250,
    options: {
      contextLimit?: number;
      client?: ClientDispatcherPorts;
      typedInput?: LiveCapabilities['typedInput'];
    } = {},
  ) {
    const bridge: GptWebRtc['bridge'] = {};
    super(
      {
        open(events) {
          bridge.callbacks = events;
          return {
            send(data) {
              if (object(JSON.parse(data))['type'] === gptProviderEvents.startSession) return true;
              return bridge.socket?.send(data) ?? false;
            },
            close() {
              bridge.socket?.close();
            },
          };
        },
      },
      timers,
      {
        ...webRtcCapabilities,
        ...(options.typedInput ? { typedInput: options.typedInput } : {}),
        ...(options.contextLimit === undefined ? {} : { contextLimit: options.contextLimit }),
      },
      options.client,
    );
    this.bridge = bridge;
  }
  override connect(input: LiveConnect, recording?: LiveRecording): void {
    webRtcIdleTimeout(input.idle);
    super.connect(input, recording);
    this.input = this.startupInput;
    this.seen.clear();
    this.abort = new AbortController();
    this.emit({ type: 'rtc.offer_requested', providerGen: input.providerGen });
  }
  async negotiate(offer: string, answerReady?: (sdp: string) => void): Promise<string> {
    if (!this.input || !this.callbacks || this.negotiating || this.session)
      throw new Error('WebRTC negotiation unavailable');
    this.negotiating = true;
    const revision = this.revision;
    try {
      const { session, forked } = await this.createMedia(offer);
      if (revision !== this.revision) {
        void session.close().catch(() => {});
        throw new Error('Stale WebRTC negotiation');
      }
      this.forked = forked;
      this.session = session;
      this.recordingStarted({ id: session.id, store: session.recordingEnabled });
      // ICE in the browser can run during the server control-channel handshake.
      answerReady?.(session.answer);
      try {
        await this.attach(false);
      } catch (error) {
        if (revision !== this.revision)
          throw new Error('Stale sideband attachment', { cause: error });
        if (error instanceof LiveConnectionRejected) throw error;
        this.negotiationError(this.input.providerGen, error);
        this.lost();
      }
      return session.answer;
    } catch (error) {
      if (revision === this.revision) this.negotiationError(this.input.providerGen, error);
      throw error;
    } finally {
      if (revision === this.revision) this.negotiating = false;
    }
  }
  private negotiationError(providerGen: number, error: unknown): void {
    if (!(error instanceof Error)) return;
    const rejected = error instanceof LiveConnectionRejected;
    this.connectionError(providerGen, error, rejected && !this.forked);
    if (rejected && this.forked) this.forkFailed();
  }
  private async createMedia(offer: string): Promise<{ session: MediaSession; forked: boolean }> {
    const input = this.input!;
    const signal = this.abort?.signal;
    const authorized = () => this.startupPhase('provider_authorized');
    const source = this.recording?.port.source;
    if (source && this.provider.fork) {
      try {
        this.startupPhase('provider_request');
        const session = await this.provider.fork(
          source.id,
          mediaForkConfig(input),
          offer,
          signal,
          authorized,
        );
        if (!signal?.aborted) this.startupPhase('provider_session_created');
        return { session, forked: true };
      } catch (error) {
        signal?.throwIfAborted();
        this.connectionError(input.providerGen, error, false);
      }
    }
    const startup = this.startupFrame!.session;
    this.startupPhase('provider_request', startup.input.length);
    const session = await this.provider.create(
      webRtcSession(input, startup),
      offer,
      signal,
      authorized,
    );
    if (!signal?.aborted) this.startupPhase('provider_session_created');
    return { session, forked: false };
  }
  protected override sendStartupInstructions(): boolean {
    const parts = this.startupInstructions.length;
    if (parts) this.startupPhase('instructions_appending', parts);
    const sent = super.sendStartupInstructions();
    if (sent) this.startupPhase('instructions_sent', parts);
    return sent;
  }
  private startupPhase(
    phase: Extract<LiveEvent, { type: 'rtc.startup' }>['phase'],
    parts?: number,
  ): void {
    if (this.input)
      this.emit({
        type: 'rtc.startup',
        phase,
        providerGen: this.input.providerGen,
        ...(parts === undefined ? {} : { parts }),
      });
  }
  private async attach(replay: boolean): Promise<void> {
    const revision = this.revision;
    const epoch = ++this.epoch;
    const callbacks = this.callbacks!;
    const recording = this.recording;
    const late = this.lateAccounting();
    const pending: string[] = [];
    let attached = false;
    const current = () => revision === this.revision && epoch === this.epoch;
    this.startupPhase('sideband_connecting');
    const socket = await this.session!.attach(
      {
        open() {},
        message: (data) => {
          if (!current()) {
            if (revision !== this.revision) recording?.receive(data);
            late(data);
            return;
          }
          if (attached) this.receiveSideband(data);
          else pending.push(data);
        },
        error: (_failure, detail) => {
          if (!attached || !current()) return;
          if (detail)
            this.connectionError(
              this.input!.providerGen,
              new Error('WebRTC sideband error', { cause: { type: 'websocket', ...detail } }),
              false,
            );
          this.lost();
        },
        closed: () => {
          if (revision !== this.revision) recording?.finish();
          if (attached && current()) this.lost();
        },
      },
      this.abort?.signal,
    );
    if (!current()) {
      socket.close();
      throw new Error('Stale sideband attachment');
    }
    this.attachment = socket;
    this.startupPhase('sideband_connected');
    this.reconnectAttempts = 0;
    attached = true;
    this.cancelWait?.();
    this.cancelWait = undefined;
    if (replay) {
      this.replaying = true;
      this.cancelReplay = this.timers.after(3000, () => {
        this.replaying = false;
        this.replayFingerprints.clear();
      });
    }
    callbacks.open();
    callbacks.message(
      JSON.stringify({
        type: gptProviderEvents.sessionStarted,
        session: {
          id: this.session?.id,
          expires_at: this.session?.expiresAt,
          store: this.session?.recordingEnabled,
        },
      }),
    );
    for (const data of pending) this.receiveSideband(data);
    for (const [id, envelope] of this.results) super.submitToolResult(id, envelope);
    this.results.clear();
  }
  private receiveSideband(data: string): void {
    let event: { [key: string]: unknown };
    try {
      event = object(JSON.parse(data));
    } catch {
      this.callbacks?.message(data);
      return;
    }
    const id = event['event_id'];
    if (typeof id === 'string') {
      if (this.seen.has(id)) return;
      this.seen.add(id);
      if (this.seen.size > 4096) this.seen.delete(this.seen.values().next().value!);
    } else if (this.replayed(event)) return;
    if (event['type'] === gptProviderEvents.sessionStarted) this.startupPhase('session_started');
    else {
      if (
        event['type'] === gptProviderEvents.instructionsAppended &&
        text(event['client_event_id']).startsWith(startupInstructionEvent)
      )
        this.startupPhase('instructions_acknowledged');
      this.callbacks?.message(data);
    }
  }
  private replayed(event: { [key: string]: unknown }): boolean {
    const type = String(event['type']);
    const key = `${type}:${this.digest.hash(JSON.stringify(event))}`;
    if (
      this.replaying &&
      (this.replayFingerprints.has(key) ||
        type === gptProviderEvents.appendInputAudio ||
        type === gptProviderEvents.outputAudioDelta)
    )
      return true;
    this.recent.delete(key);
    this.recent.add(key);
    if (this.recent.size > 128) this.recent.delete(this.recent.values().next().value!);
    return false;
  }
  private lost(): void {
    if (this.forked) {
      this.forkFailed();
      return;
    }
    this.suspendClient();
    const old = this.attachment;
    this.attachment = undefined;
    this.ready = false;
    this.replayFingerprints = new Set(this.recent);
    this.cancelReplay?.();
    this.replaying = false;
    ++this.epoch;
    old?.close();
    this.emit({ type: 'rtc.disconnected', providerGen: this.input!.providerGen });
    if (this.input) this.reattach();
  }
  private reattach(): void {
    const revision = this.revision;
    const delay = retryDelay(this.reconnectAttempts++, this.timers, this.reattachDelayMs);
    this.cancelWait = this.timers.after(delay, () => {
      this.cancelWait = undefined;
      void this.attach(true).catch((error: unknown) => {
        if (revision !== this.revision || !this.input) return;
        const rejected = error instanceof LiveConnectionRejected;
        if (error instanceof Error) this.connectionError(this.input.providerGen, error, rejected);
        if (!rejected) this.reattach();
      });
    });
  }
  private connectionError(providerGen: number, error: unknown, rejected: boolean): void {
    if (!(error instanceof Error)) return;
    this.emit({
      type: 'error',
      providerGen,
      code: rejected ? 'provider_rejected' : 'provider_observation',
      message: error.message,
      ...providerDiagnostic(error.cause),
    });
  }
  power(state: string): boolean {
    // Timeout is configured at creation. Only session.paused confirms actual standby.
    return state === 'standby' && this.attachment !== undefined;
  }
  override sendAudio(): boolean {
    return false;
  }
  override submitToolResult(
    callId: string,
    envelope: ExternalEnvelope,
    providerGen = this.input?.providerGen,
  ): void {
    if (!this.input || providerGen !== this.input.providerGen) return;
    if (!this.attachment) {
      this.results.set(callId, envelope);
      return;
    }
    super.submitToolResult(callId, envelope, providerGen);
  }
  override close(reason = 'close_requested'): void {
    this.abort?.abort();
    this.abort = undefined;
    this.cancelReplay?.();
    this.cancelReplay = undefined;
    this.replaying = false;
    this.replayFingerprints.clear();
    this.recent.clear();
    this.cancelWait?.();
    this.cancelWait = undefined;
    const unattached = this.session && !this.attachment ? this.session : undefined;
    const recording = this.recording;
    const late = this.lateAccounting();
    const input = this.input;
    this.input = undefined;
    this.session = undefined;
    this.revision++;
    this.epoch++;
    if (input) this.emit({ type: 'rtc.close_requested', providerGen: input.providerGen });
    super.close(reason);
    this.attachment = undefined;
    this.callbacks = undefined;
    this.negotiating = false;
    this.reconnectAttempts = 0;
    this.results.clear();
    if (unattached)
      void unattached
        .close((data) => {
          recording?.receive(data);
          late(data);
        })
        .catch(() => {})
        .finally(() => recording?.finish());
  }
}

export function webRtcSession(
  input: LiveConnect,
  session = startupContext(input, gptLiveCapabilities.contextLimit!).event.session,
): object {
  const startup = { ...session };
  delete startup.audio;
  const timeout = webRtcIdleTimeout(input.idle);
  const standby = (input.idle?.policy ?? 'active') !== 'active';
  const { wakeThreshold } = gptConnectionOptions(input.options);
  return {
    ...startup,
    ...(input.voice ? { audio: voiceOutput(input.voice) } : {}),
    client: webRtcClient,
    ...(standby ? { idle_timeout_s: timeout } : {}),
    ...(standby || wakeThreshold !== undefined
      ? {
          wake_policy: {
            type: 'speech',
            ...(wakeThreshold === undefined ? {} : { vad_threshold: wakeThreshold }),
          },
        }
      : {}),
  };
}
export function webRtcIdleTimeout(idle?: IdleConfig): number {
  const timeout = idle?.standbyAfterSeconds ?? 5;
  if (
    !Number.isInteger(timeout) ||
    timeout < 5 ||
    timeout > 60 ||
    timeout >= (idle?.closeAfterSeconds ?? 15)
  )
    throw new Error('WebRTC standby timeout must be 5 to 60 seconds and below closeAfterSeconds');
  return timeout;
}
