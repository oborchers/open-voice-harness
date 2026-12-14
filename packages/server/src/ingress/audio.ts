import { retryDelay } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';
import { encodeAudio } from '@ovh/core/contracts';
import type {
  AudioControl,
  HearingCapture,
  ProviderCloseReason,
  AttentionSignal,
  AudioPacket,
  AudioRelay,
  ClientLease,
  ClientLink,
  Digest,
  LiveAdapter,
  LiveConnect,
  LiveEvent,
  RuntimeConfig,
  ResolvedLive,
  Scheduler,
  Session,
  SessionId,
} from '@ovh/core/contracts';
import { TurnPlayback } from './turn-playback';
import { RtcRelay } from './rtc-relay';
import {
  controlGeneration,
  outputPacket,
  welcomeFrame,
  audiblePacket,
  playbackPacket,
  rememberTranscript,
  recordProviderOpened,
  recordOutput,
  recordReplayGap,
  canReplay,
  powerSignal,
  voicePresence,
  recordInactiveProviderEvent,
  connectionSignal,
  recordPlaybackControl,
  reserveProvider,
  VoiceReadyWaiters,
  atProviderExpiry,
  providerFailure,
  type ProviderFailure,
  providerStartFailure,
  recordLiveEvent,
} from './relay-output';
import { RecoveryBuffer } from './recovery-buffer';
import type { ConversationSummaryWorker } from './conversation-summary';
import { VoiceRefresh } from './voice-refresh';
import { resumeLine } from './voice-context';
import { VoiceIdle } from './voice-idle';
import { VoiceLimits } from './voice-limits';
import type { LiveSpend } from './voice-limits';
import { captureBrowserOutput } from './hearing-capture';
import { connectVoiceProvider } from './voice-recording';
import {
  AudioFrameError,
  AudioFrameErrors,
  readAudioControl,
  readAudioPacket,
} from './audio-input';

export interface RelayOptions {
  store: Store;
  hearingCapture?: HearingCapture | undefined;
  sessionId: SessionId;
  live: LiveAdapter;
  lease: ClientLease;
  profile: RuntimeConfig['profile'];
  resolved: ResolvedLive;
  spend?: LiveSpend | undefined;
  earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  input: () => LiveConnect;
  scheduler: Scheduler;
  digest: Digest;
  recordingProfile?: string | undefined;
  token: () => string;
  attention?: AttentionSignal;
  summary?: ConversationSummaryWorker | undefined;
  endSession?: () => void;
  expireVoiceMessages?: () => void;
  callState?: (active: boolean) => void;
}
export class VoiceRelay implements AudioRelay {
  private session: Session;
  private readonly idle: VoiceIdle;
  private started = false;
  private active = false;
  private ready = false;
  private renewingTransport = false;
  private readonly context: VoiceRefresh;
  private stopped = false;
  private claimed = false;
  private attempts = 0;
  private awayAt: number | undefined;
  private awayProviderGen: number | undefined;
  private pendingLine: string | undefined;
  private gap = 0;
  private readonly pending = new Map<ClientLink, number>();
  private readonly frameErrors = new AudioFrameErrors();
  private readonly buffer: RecoveryBuffer;
  private readonly readyWaiters = new VoiceReadyWaiters();
  private readonly limits: VoiceLimits;
  private cancelGrace: (() => void) | undefined;
  private cancelRetry: (() => void) | undefined;
  private cancelStable: (() => void) | undefined;
  private cancelExpiry: (() => void) | undefined;
  private readonly unsubscribe: () => void;
  private readonly rtc: RtcRelay;
  private readonly turnPlayback: TurnPlayback;
  constructor(private readonly options: RelayOptions) {
    this.limits = new VoiceLimits(options, (reason) => this.limit(reason));
    this.turnPlayback = new TurnPlayback(options.store, options.sessionId);
    this.buffer = new RecoveryBuffer(options.profile.recovery?.bufferSeconds);
    this.context = new VoiceRefresh({
      store: options.store,
      id: options.sessionId,
      live: options.live,
      scheduler: options.scheduler,
      profile: options.profile,
    });
    this.session = options.store.session(options.sessionId);
    this.rtc = new RtcRelay({
      live: options.live,
      send: (data) => this.send(data),
      startup: (phase) => options.store.recordEvent(options.sessionId, 'call.startup', { phase }),
      state: () => ({ session: this.session, active: this.active, link: options.lease.current }),
      disconnected: () => {
        this.cancelStable?.();
        this.ready = false;
        this.context.close();
      },
      retry: () => this.retry('WebRTC negotiation or media connection failed', 'rtc.control'),
    });
    this.idle = new VoiceIdle({
      store: options.store,
      id: options.sessionId,
      live: options.live,
      profile: options.profile,
      scheduler: options.scheduler,
      ...(options.attention ? { attention: options.attention } : {}),
      state: () => ({
        ready: this.ready,
        active: this.active,
        away: this.awayAt !== undefined,
        started: this.started,
      }),
      stopPlayback: () => {
        this.session = options.store.connect(this.session.id, 'playback');
        this.interrupt();
        this.signal('provider_generation');
      },
      pause: () => this.context.bridge(),
      closeProvider: () => this.closeProvider('idle_policy'),
      endSession: () => {
        this.signal('silence_timeout');
        this.finish('silence_timeout', 'idle.timeout');
      },
      openProvider: () => this.openProvider(true, undefined, true),
      signal: (power) => this.send(powerSignal(power, this.session.providerGen)),
    });
    this.unsubscribe = options.live.subscribe((event) => this.event(event));
  }
  get callActive(): boolean {
    return this.active || (this.claimed && !this.stopped);
  }
  get voiceStatus() {
    const attached =
      this.started && !this.stopped && this.options.lease.current && this.awayAt === undefined;
    const since = attached ? this.options.store.voice.since(this.session.id) : undefined;
    return voicePresence(since, this.idle.power, this.active && this.ready);
  }
  attach(link: ClientLink): void {
    this.pending.set(link, this.options.store.session(this.session.id).clientGen);
  }
  revoke(link: ClientLink): void {
    this.pending.delete(link);
    if (link === this.options.lease.current) this.finish('user_ended', 'client.revoke');
  }
  detach(
    link: ClientLink,
    reason: 'transport_lost' | 'invalid_audio_control' = 'transport_lost',
  ): void {
    this.pending.delete(link);
    if (link !== this.options.lease.current || this.stopped) return;
    this.diagnose('audio.client_away', 'relay.detach', reason, link);
    this.options.lease.detach(link);
    this.options.store.voice.detached(this.session.id);
    this.started = false;
    this.idle.away();
    this.options.live.activity?.(false);
    this.awayAt = this.now();
    this.awayProviderGen = this.session.providerGen;
    this.options.store.voice.away(this.session.id);
    this.options.store.voiceStatus(this.session.id, 'client_away');
    this.cancelGrace?.();
    const grace = this.options.profile.recovery?.graceSeconds ?? 0;
    if (grace > 0)
      this.cancelGrace = this.options.scheduler.after(grace * 1000, () => {
        this.options.expireVoiceMessages?.();
        this.closeProvider('client_away');
        this.options.store.voiceStatus(this.session.id, 'detached');
        this.options.callState?.(false);
      });
    else if (reason === 'transport_lost') this.options.expireVoiceMessages?.();
  }
  private now(): number {
    return this.options.store.voice.now();
  }
  private signal(reason: string, message?: string): void {
    this.send(JSON.stringify(connectionSignal(this.session, reason, message)));
  }
  private send(data: string | Uint8Array): void {
    const link = this.options.lease.current;
    if (link && !link.send(data)) {
      this.detach(link);
      link.close();
    }
  }
  receive(link: ClientLink, data: string | Uint8Array): void {
    if (link !== this.options.lease.current && !this.pending.has(link)) return;
    let path = typeof data === 'string' ? 'receive.control' : 'receive.pcm';
    try {
      if (typeof data === 'string') {
        const control = readAudioControl(data);
        path += `.${control.type}`;
        this.control(control, link);
        return;
      }
      if (!this.started || link !== this.options.lease.current)
        throw new AudioFrameError('Audio before hello');
      const frame = readAudioPacket(data);
      path = 'receive.pcm.forward';
      this.forward(frame);
    } catch (error) {
      if (error instanceof AudioFrameError) this.discard(link, path, error.message);
      else if (link === this.options.lease.current)
        this.retry('Unexpected audio input handler failure', path);
      else {
        this.diagnose('audio.input_failed', path, 'Unexpected audio input handler failure', link);
        this.pending.delete(link);
        link.close();
      }
    }
  }
  private forward(frame: AudioPacket): void {
    const { clientGen, providerGen, playbackEpoch } = frame.header;
    if (this.idle.input(frame)) return;
    if (
      (this.ready || this.renewingTransport) &&
      this.options.store.accepts(this.session.id, { clientGen, providerGen, playbackEpoch })
    )
      this.options.live.sendAudio(frame);
  }
  private discard(link: ClientLink, path: string, error: string): void {
    const count = this.frameErrors.add(link, this.now());
    this.diagnose('audio.frame_discarded', path, error, link, count);
    if (count < 3) return;
    if (link !== this.options.lease.current) return this.reject(link, 'invalid_audio_control');
    // Let the browser's socket recovery reuse the current call and resume token.
    this.detach(link, 'invalid_audio_control');
    link.close();
  }
  private diagnose(type: string, path: string, error: string, link?: ClientLink, count?: number) {
    this.options.store.recordEvent(this.session.id, type, {
      path,
      error,
      state: this.options.lease.current === link && link ? 'attached' : link ? 'pending' : 'away',
      active: this.active,
      ready: this.ready,
      transport: this.options.resolved.transport,
      ...(count === undefined ? {} : { count }),
    });
  }
  private reject(link: ClientLink, reason: string): void {
    link.send(JSON.stringify(connectionSignal(this.session, reason)));
    this.pending.delete(link);
    link.close();
  }
  private control(control: AudioControl, link: ClientLink): void {
    if (control.type === 'hello') return this.hello(control, link);
    if (!this.started || link !== this.options.lease.current)
      throw new AudioFrameError('Control before hello');
    if (control.type === 'finish') return this.finish('user_ended', 'receive.control.finish');
    const g = controlGeneration(control);
    if (
      !this.options.store.accepts(this.session.id, {
        clientGen: g.clientGen,
        providerGen: g.providerGen,
      })
    )
      return;
    if (control.type === 'hearing_pcm')
      return captureBrowserOutput(this.options, this.session, control, link, this.now());
    if (this.idle.powerControl(control, this.session.playbackEpoch)) return;
    if (this.rtc.control(control, link)) return;
    if (control.type === 'clear') {
      if (control.playbackEpoch <= this.session.playbackEpoch) return;
      if (control.playbackEpoch !== this.session.playbackEpoch + 1)
        throw new AudioFrameError('Playback epoch advanced by more than one');
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.interrupt(control.reason, control.speechEvidence === 'transcript');
      this.recordControl(control);
    } else if (g.playbackEpoch === this.session.playbackEpoch) {
      this.recordControl(control);
      if (control.type === 'receipt') this.receipt(control.progress);
    }
  }
  private receipt(progress: Extract<AudioControl, { type: 'receipt' }>['progress']): void {
    if (progress.samplePosition !== undefined) this.buffer.acknowledge(progress.samplePosition);
    this.turnPlayback.receipt(progress);
    this.options.live.reportPlayed(progress);
    this.idle.receipt(progress);
    if (this.active) this.options.store.voice.budget(this.session.id, true);
  }
  private recordControl(control: AudioControl): void {
    if (control.type === 'activity') {
      this.idle.activity(control.speaking);
      if (this.ready || this.renewingTransport) this.options.live.activity?.(control.speaking);
    }
    this.idle.playback(control);
    recordPlaybackControl(this.options.store, this.session.id, control, this.options.live);
  }
  private hello(control: Extract<AudioControl, { type: 'hello' }>, link: ClientLink): void {
    const expected = this.pending.get(link);
    if (expected === undefined) return;
    if (
      this.options.live.negotiate &&
      !control.capabilities?.some((capability) => capability === 'rtc')
    ) {
      this.reject(link, 'client_outdated');
      return;
    }
    const token = this.options.token();
    let claim;
    try {
      claim = this.options.store.claimVoice(
        this.session.id,
        expected,
        { ...control, token, newStart: control.newStart === true && !this.active },
        this.options.digest,
      );
    } catch {
      this.reject(link, 'taken_over');
      return;
    }
    if (control.newStart && !control.resumeToken) this.attempts = 0;
    if (this.claimed && !claim.resumed) {
      this.options.store.voice.detached(this.session.id);
      this.options.expireVoiceMessages?.();
    }
    this.options.callState?.(true);
    this.resumeClient(control, link, claim, token);
  }
  private resumeClient(
    control: Extract<AudioControl, { type: 'hello' }>,
    link: ClientLink,
    claim: ReturnType<Store['claimVoice']>,
    token: string,
  ): void {
    this.options.summary?.start();
    this.claimed = true;
    this.gap = claim.gap;
    const previous = this.options.lease.current;
    previous?.send(JSON.stringify(connectionSignal(this.session, 'taken_over')));
    this.options.lease.attach(link);
    this.options.store.voice.attached(this.session.id);
    this.pending.delete(link);
    this.session = claim.session;
    this.stopped = false;
    this.started = true;
    const idleClosed = this.idle.power === 'closed';
    this.idle.start();
    this.cancelGrace?.();
    const replay = this.active && canReplay(claim, this.session.providerGen, this.awayProviderGen);
    const gap = claim.resumed && (!replay || !this.buffer.covers(control.lastPlayed));
    this.prepareReplay(claim.gap, replay, gap);
    this.awayAt = undefined;
    // A replacement browser cannot resume the previous peer's direct media session.
    if (this.options.live.negotiate && this.active) this.closeProvider('client_replaced');
    const welcome = () => {
      this.send(JSON.stringify(welcomeFrame(this.session, this.options, token, claim.resumed)));
      if (gap) this.signal('playback_replay_gap');
    };
    if (!this.active) return this.openProvider(false, welcome, idleClosed);
    welcome();
    if (this.ready) {
      this.send(JSON.stringify({ type: 'ready', providerGen: this.session.providerGen }));
      if (replay && !this.options.live.negotiate) this.replay(control.lastPlayed);
      this.reentry(claim.gap);
    }
  }
  private prepareReplay(gapMs: number, replay: boolean, gap: boolean): void {
    if (!replay) {
      this.interrupt();
      this.session = this.options.store.connect(this.session.id, 'playback');
    }
    this.pendingLine = gap
      ? recordReplayGap(this.options, this.session.id, gapMs, replay)
      : undefined;
  }
  private openProvider(update: boolean, before?: () => void, idleWake = false): void {
    this.closeProvider('renewal');
    if (!this.options.lease.current) {
      this.options.callState?.(false);
      return;
    }
    this.buffer.clear();
    const remaining = this.limits.remaining();
    if (remaining <= 0) return this.limit();
    if (!this.limits.available()) return this.limit('cost_limit');
    const recovery = this.options.profile.recovery;
    const delay = this.options.store.voice.connectionDelay(
      this.session.id,
      (recovery?.renewalMinSeconds ?? 0) * 1000,
    );
    if (delay > 0) {
      this.cancelRetry = this.options.scheduler.after(delay, () =>
        this.openProvider(update, before, idleWake),
      );
      return;
    }
    if (!reserveProvider(this.options.store, this.session.id, this.options.profile, idleWake)) {
      this.limit(idleWake ? 'wake_limit' : 'provider_limit');
      return;
    }
    this.turnPlayback.reset();
    this.session = this.options.store.connect(this.session.id, 'provider');
    this.active = true;
    recordProviderOpened(
      this.options.store,
      this.session.id,
      this.options.live,
      this.options.resolved,
    );
    this.limits.open(remaining);
    if (update) {
      this.signal('reconnecting');
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.signal('provider_generation');
    }
    before?.();
    const providerGen = this.session.providerGen;
    connectVoiceProvider(this.options, providerGen, !update && !idleWake, {
      current: () => this.active && this.session.providerGen === providerGen,
      waiting: () => this.signal('restoring_conversation'),
      failed: (error) => {
        const [failure, details] = providerStartFailure(this.options, this.session, error);
        this.handleFailure(failure, 'provider.connect', details);
      },
    });
  }
  private retry(error: string, path: string): void {
    this.diagnose('provider.retry', path, error, this.options.lease.current);
    this.closeProvider('error');
    if (this.stopped || !this.options.lease.current) return;
    this.signal('reconnecting');
    const delay = retryDelay(this.attempts++, this.options.scheduler);
    this.cancelRetry = this.options.scheduler.after(delay, () => this.openProvider(true));
  }
  private closeProvider(reason: ProviderCloseReason): void {
    this.cancelStable?.();
    this.cancelStable = undefined;
    this.limits.close();
    this.cancelExpiry?.();
    this.context.close();
    this.cancelRetry?.();
    this.cancelExpiry = this.cancelRetry = undefined;
    const active = this.active;
    this.active = false;
    this.ready = false;
    this.renewingTransport = false;
    this.idle.providerClosed();
    if (active) {
      this.options.live.activity?.(false);
      this.options.store.voice.budget(this.session.id, false);
      this.options.store.recordEvent(this.session.id, 'provider.close_requested', { reason });
      this.options.live.close(reason);
    }
  }
  private limit(reason = 'limit'): void {
    this.signal(reason);
    this.finish(reason === 'cost_limit' ? 'cost_limit' : 'time_limit', 'voice.limit', reason);
  }
  private interrupt(reason?: 'speech' | 'manual' | 'device', confirmedSpeech?: boolean): void {
    this.turnPlayback.interrupt();
    this.idle.interrupted(reason, confirmedSpeech);
    this.buffer.clear();
    this.options.store.recordEvent(this.session.id, 'playback.interrupted', {
      status: 'interrupted',
    });
  }
  private replay(cursor?: { segment: number; samplePosition: number }): void {
    for (const packet of this.buffer.replay(cursor)) this.packet(packet);
  }
  private packet(packet: AudioPacket): void {
    this.send(encodeAudio(playbackPacket(packet, this.session)));
  }

  private event(event: LiveEvent): void {
    if (event.providerGen !== this.session.providerGen) return;
    if (!this.active) {
      if (event.type === 'rtc.close_requested') this.send(JSON.stringify(event));
      recordInactiveProviderEvent(this.options.store, this.session.id, event);
      return;
    }
    if (event.type === 'audio') {
      this.output(event);
      return;
    }
    this.idle.deliveryEvent(event);
    if (!recordLiveEvent(this.options.store, this.session.id, event)) return;
    if (event.type === 'transportRenewed') {
      this.renewingTransport = event.phase === 'started';
      this.ready = event.phase === 'completed';
      if (this.ready) this.readyWaiters.settle(true);
      this.send(JSON.stringify(event));
      return;
    }
    this.relayEvent(event);
  }
  private relayEvent(event: LiveEvent): void {
    this.rtc.event(event);
    if (event.type === 'transcript') {
      rememberTranscript(this.options.store, this.session.id, event);
      this.options.summary?.refresh();
      this.idle.activity();
    }
    this.turnPlayback.event(event);
    this.limits.usage(event);
    if (event.type === 'error' && event.code === 'fork_start_failed')
      return this.openProvider(true);
    if (event.type === 'sessionLimit') return this.limit(event.reason);
    if (event.type === 'outputInterrupted') {
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.interrupt();
      this.signal('provider_generation');
    }
    const failure = providerFailure(event);
    if (failure) return this.handleFailure(failure, `live.${event.type}`);
    this.send(JSON.stringify(event));
    this.context.event(event);
    if (event.type === 'paused') this.idle.observed('standby');
    if (event.type === 'resumed') this.idle.observed('active');
    if (event.type === 'ready') this.providerReady(event);
  }
  private handleFailure(failure: ProviderFailure, path: string, details?: string): void {
    if (failure === 'rejected' || failure === 'ended') {
      const reason = failure === 'rejected' ? 'provider_unavailable' : 'provider_ended';
      this.signal(details ? 'instructions_too_long' : reason, details);
      this.finish('error', path, details ? 'instructions_too_long' : reason);
    } else if (failure !== 'command') this.retry(failure, path);
  }
  private providerReady(event: Extract<LiveEvent, { type: 'ready' }>): void {
    this.ready = true;
    this.readyWaiters.settle(true);
    this.stability();
    this.idle.ready();
    this.cancelExpiry?.();
    if (event.expiresAt !== undefined) {
      const expiresAt = event.expiresAt * 1000;
      const expire =
        expiresAt <= this.now()
          ? () => this.retry('provider_expired', 'provider.expiry')
          : () => this.openProvider(true);
      this.cancelExpiry = atProviderExpiry(
        this.options.scheduler,
        () => this.now(),
        expiresAt,
        expire,
      );
    }
    this.context.start();
    this.reentry(this.gap);
  }
  private stability(): void {
    this.cancelStable?.();
    this.cancelStable = this.options.scheduler.after(60000, () => {
      this.options.store.voice.stableProvider(this.session.id);
      this.attempts = 0;
    });
  }
  private output(event: Extract<LiveEvent, { type: 'audio' }>): void {
    const packet = outputPacket(event, this.session, this.now(), this.options);
    if (
      !this.options.live.negotiate &&
      audiblePacket(packet, this.options.profile.player?.outputSilenceRms ?? 0.001)
    )
      this.idle.output();
    recordOutput(this.options.store, this.session, packet);
    // Sideband reflection is an activity observation, never device playout evidence.
    if (this.options.live.negotiate) return;
    this.turnPlayback.audio(this.session);
    this.buffer.append(packet);
    if (this.options.lease.current) this.packet(packet);
  }
  private reentry(gap: number): void {
    if (!this.pendingLine || !this.ready) return;
    this.context.refresh();
    if (this.options.live.capabilities.contextInjection === 'unsupported') return;
    this.options.live.inject(
      resumeLine(this.options.store, this.session.id, this.pendingLine, gap),
      'spoken',
    );
    this.pendingLine = undefined;
  }
  private finish(reason: ProviderCloseReason, path: string, error: string = reason): void {
    if (this.claimed || this.active)
      this.diagnose('voice.finished', path, error, this.options.lease.current);
    this.options.store.voice.detached(this.session.id);
    this.options.expireVoiceMessages?.();
    this.options.endSession?.();
    this.options.callState?.(false);
    this.options.summary?.close();
    this.stopped = true;
    this.idle.close();
    this.started = false;
    this.closeProvider(reason);
    this.cancelGrace?.();
    this.cancelGrace = undefined;
    this.readyWaiters.settle(false);
    this.buffer.clear();
    const link = this.options.lease.current;
    if (link) {
      this.options.lease.detach(link);
      link.close();
    }
    if (this.claimed) this.options.store.voiceStatus(this.session.id, 'detached');
    this.claimed = false;
  }
  endForSwitch(): void {
    this.signal('conversation_changed');
    this.close('conversation.switch');
  }
  get callState() {
    return { active: this.callActive, ready: this.active && this.ready };
  }
  waitForReady(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || !this.callActive) return Promise.resolve(false);
    if (!this.ready && this.options.lease.current) this.idle.wake('attention');
    if (this.ready) return Promise.resolve(true);
    if (!this.callActive) return Promise.resolve(false);
    return this.readyWaiters.wait(signal);
  }
  close(path = 'runtime.shutdown'): void {
    this.finish('shutdown', path);
    for (const link of this.pending.keys()) link.close();
    this.pending.clear();
    this.unsubscribe();
    this.idle.dispose();
  }
}
