import type { Store } from '@ovh/core';
import type {
  AudioControl,
  HearingCapture,
  ProviderCloseReason,
  AttentionSignal,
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
import { AwayDeadline } from './away-deadline';
import { RtcRelay } from './rtc-relay';
import {
  controlGeneration,
  outputPacket,
  welcomeFrame,
  audiblePacket,
  rememberTranscript,
  recordProviderOpened,
  recordProviderClose,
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
  providerFailure,
  type ProviderFailure,
  providerStartFailure,
  recordLiveEvent,
} from './relay-output';
import { RecoveryBuffer } from './recovery-buffer';
import type { ConversationSummaryWorker } from './conversation-summary';
import { VoiceRefresh } from './voice-refresh';
import { VoiceIdle } from './voice-idle';
import { VoiceLimits, type LiveSpend } from './voice-limits';
import { CallGuard, CallOwnerMismatch } from './call-guard';
import { ProviderRecovery } from './provider-recovery';
import { captureBrowserOutput } from './hearing-capture';
import { connectVoiceProvider } from './voice-recording';
import { AudioChannel, AudioFrameError, explicitCallStart, forwardAudio } from './audio-channel';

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
  recordingProfile?: () => string;
  token: () => string;
  attention?: AttentionSignal;
  summary?: ConversationSummaryWorker | undefined;
  endSession?: () => void;
  expireVoiceMessages?: () => void;
  callState?: (active: boolean) => void;
  callLifecycle?: { startCall(): void; finishCall?(): void };
  backgroundWork?: () => boolean;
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
  private awayAt: number | undefined;
  private awayProviderGen: number | undefined;
  private pendingLine: string | undefined;
  private gap = 0;
  private readonly channel: AudioChannel;
  private readonly buffer: RecoveryBuffer;
  private readonly readyWaiters = new VoiceReadyWaiters();
  private readonly limits: VoiceLimits;
  private readonly guard: CallGuard;
  private readonly recovery: ProviderRecovery;
  private readonly away: AwayDeadline;
  private readonly unsubscribe: () => void;
  private readonly rtc: RtcRelay;
  private readonly turnPlayback: TurnPlayback;
  constructor(private readonly options: RelayOptions) {
    this.channel = new AudioChannel(options, {
      status: () => ({ active: this.active, ready: this.ready }),
      control: (control, link) =>
        control.type === 'leaving' ? this.leave(link) : this.control(control, link),
      packet: (frame) =>
        forwardAudio(
          frame,
          options,
          this.session.id,
          this.ready || this.renewingTransport,
          this.idle,
        ),
      away: (reason) => this.clientAway(reason),
      retry: (error, path) => this.recovery.retry(error, path),
      exhausted: () => this.endRecovery('invalid_audio_control', 'audio_reconnects_exhausted'),
    });
    this.away = new AwayDeadline(options.scheduler, options.profile.recovery);
    this.limits = new VoiceLimits(options, (reason) => this.limit(reason));
    this.guard = new CallGuard(options, {
      signal: (reason, message) => this.signal(reason, message),
      end: (reason) => this.endCall(reason, reason, 'call.deadline'),
    });
    this.recovery = new ProviderRecovery(options, {
      mayRecover: (kind) => this.guard.mayRecover(kind),
      declined: (path, failure) => this.endCall('provider_ended', 'error', path, failure),
      exhausted: () => this.endRecovery('provider_unavailable', 'provider_retries_exhausted'),
      diagnose: (error, path, attempt) =>
        this.channel.diagnose('provider.retry', path, error, options.lease.current, attempt),
      prepare: () => this.prepareRetry(),
      open: () => this.openProvider(true),
      expired: () => this.handleFailure('provider_expired', 'provider.expiry'),
    });
    this.turnPlayback = new TurnPlayback(options.store, options.sessionId);
    this.buffer = new RecoveryBuffer(options.profile.recovery?.bufferSeconds);
    this.context = new VoiceRefresh(options, () => this.guard.holdAttention());
    this.session = options.store.session(options.sessionId);
    this.rtc = new RtcRelay({
      live: options.live,
      send: (data) => this.channel.send(data),
      startup: (phase) => options.store.recordEvent(options.sessionId, 'call.startup', { phase }),
      state: () => ({ session: this.session, active: this.active, link: options.lease.current }),
      disconnected: () => {
        this.recovery.unstable();
        this.ready = false;
        this.context.close();
      },
      retry: () =>
        this.recovery.retry(
          'WebRTC negotiation or media connection failed',
          'rtc.control',
          'control',
        ),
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
      holdAttention: () => this.guard.holdAttention(),
      closeProvider: () => this.closeProvider('idle_policy'),
      openProvider: () => this.openProvider(true, undefined, true),
      signal: (power) => this.channel.send(powerSignal(power, this.session.providerGen)),
    });
    this.unsubscribe = options.live.subscribe((event) => this.event(event));
  }
  get callActive(): boolean {
    return this.active || (this.claimed && !this.stopped);
  }
  endByOperator(owner?: string, id?: string): boolean {
    if (!this.callActive || (id && !this.guard.matches(owner, id))) return false;
    if (owner !== undefined && !this.guard.ownedBy(owner)) throw new CallOwnerMismatch();
    this.endCall('call_ended', 'user_ended', 'call.end');
    return true;
  }
  describeCall = (owner: string) => this.guard.describe(owner, this.voiceStatus.state);
  typedActivity(userInput: boolean): void {
    this.guard.activity(userInput);
  }
  get voiceStatus() {
    const attached =
      this.started && !this.stopped && this.options.lease.current && this.awayAt === undefined;
    const since = attached ? this.options.store.voice.since(this.session.id) : undefined;
    return voicePresence(since, this.idle.power, this.active && this.ready);
  }
  attach(link: ClientLink): void {
    this.channel.attach(link);
  }
  revoke(link: ClientLink): void {
    if (this.channel.revoke(link)) this.finish('user_ended', 'client.revoke');
  }
  detach(link: ClientLink): void {
    this.channel.detach(link);
  }
  private clientAway(reason: 'transport_lost' | 'invalid_audio_control'): void {
    if (this.stopped) return;
    this.guard.away();
    this.options.store.voice.detached(this.session.id);
    this.started = false;
    this.idle.away();
    this.options.live.activity?.(false);
    this.awayAt = this.options.store.voice.now();
    this.awayProviderGen = this.session.providerGen;
    this.options.store.voice.away(this.session.id);
    this.options.store.voiceStatus(this.session.id, 'client_away');
    const timed = this.away.start((tab) => {
      if (tab) return this.finish('tab_closed', 'leave.expired');
      this.options.expireVoiceMessages?.();
      this.options.endSession?.();
      this.closeProvider('client_away');
      this.options.store.voiceStatus(this.session.id, 'detached');
      this.options.callState?.(false);
    });
    if (!timed && reason === 'transport_lost') this.options.expireVoiceMessages?.();
  }
  /** The page is unloading. A short window lets a reload resume; with the window off the call ends. */
  private leave(link: ClientLink): void {
    if (link === this.options.lease.current && !this.away.leave())
      this.finish('user_ended', 'receive.control.leaving');
  }
  private signal(reason: string, message?: string): void {
    this.channel.send(JSON.stringify(connectionSignal(this.session, reason, message)));
  }
  receive(link: ClientLink, data: string | Uint8Array): void {
    this.channel.receive(link, data);
  }
  private control(control: Exclude<AudioControl, { type: 'leaving' }>, link: ClientLink): void {
    if (control.type === 'hello') return this.hello(control, link);
    if (!this.started || link !== this.options.lease.current)
      throw new AudioFrameError('Control before hello');
    if (control.type === 'finish') return this.finish('user_ended', 'receive.control.finish');
    // The sound key is a state of this call and client link, whichever provider generation runs.
    if (control.type === 'sound') return this.sound(control);
    const g = controlGeneration(control);
    if (
      !this.options.store.accepts(this.session.id, {
        clientGen: g.clientGen,
        providerGen: g.providerGen,
      })
    )
      return;
    if (control.type === 'keep_call') return this.guard.keepCall();
    if (control.type === 'hearing_pcm')
      return captureBrowserOutput(this.options, this.session, control, link);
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
  /** The sound key is a call state, not playback evidence, so no playback epoch gates it. */
  private sound(control: Extract<AudioControl, { type: 'sound' }>): void {
    const { store } = this.options;
    store.resultReading.setSound(this.session.id, control.off);
    this.turnPlayback.sound(control.off);
    store.recordEvent(this.session.id, 'playback.sound', control);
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
    if (control.type === 'diagnostic' && control.microphoneState)
      this.guard.microphone(control.microphoneState);
    this.idle.playback(control);
    recordPlaybackControl(this.options.store, this.session.id, control, this.options.live);
  }
  private hello(control: Extract<AudioControl, { type: 'hello' }>, link: ClientLink): void {
    const expected = this.channel.expected(link);
    if (expected === undefined) return;
    if (
      this.options.live.negotiate &&
      !control.capabilities?.some((capability) => capability === 'rtc')
    ) {
      this.channel.reject(link, 'client_outdated');
      return;
    }
    const token = this.options.token();
    const newStart = explicitCallStart(control) && !this.claimed;
    const claim = this.channel.claimVoice(
      link,
      expected,
      { ...control, token, newStart },
      this.options.digest,
    );
    if (!claim) return;
    if (newStart) {
      this.recovery.reset();
      this.options.store.resultReading.resetSound(this.session.id);
      this.turnPlayback.sound(false);
    }
    if (!this.claimed) this.options.callLifecycle?.startCall();
    if (this.claimed && !claim.resumed) {
      this.options.store.voice.detached(this.session.id);
      this.options.expireVoiceMessages?.();
    }
    this.options.callState?.(true);
    this.resumeClient({ ...control, newStart }, link, claim, token);
  }
  private resumeClient(
    control: Extract<AudioControl, { type: 'hello' }>,
    link: ClientLink,
    claim: ReturnType<Store['claimVoice']>,
    token: string,
  ): void {
    if (!this.claimed) this.options.summary?.start(true);
    this.guard.claim(link, claim.resumed);
    this.claimed = true;
    this.gap = claim.gap;
    this.channel.claim(link, this.session, explicitCallStart(control));
    this.options.store.voice.attached(this.session.id);
    this.session = claim.session;
    this.stopped = false;
    this.started = true;
    const idleClosed = this.idle.power === 'closed';
    this.idle.start();
    this.away.clear();
    const replay = this.active && canReplay(claim, this.session.providerGen, this.awayProviderGen);
    const gap = claim.resumed && (!replay || !this.buffer.covers(control.lastPlayed));
    this.prepareReplay(claim.gap, replay, gap);
    this.awayAt = undefined;
    const welcome = () => {
      this.channel.send(
        JSON.stringify(welcomeFrame(this.session, this.options, token, claim.resumed)),
      );
      if (gap) this.signal('playback_replay_gap');
    };
    if (this.replaceClientProvider(claim.resumed, idleClosed, welcome)) return;
    welcome();
    this.channel.replayContext(this.session.providerGen);
    if (this.ready) {
      this.channel.send(JSON.stringify({ type: 'ready', providerGen: this.session.providerGen }));
      if (replay && !this.options.live.negotiate)
        this.channel.packets(this.buffer.replay(control.lastPlayed), this.session);
      this.pendingLine = this.context.reentry(this.pendingLine, claim.gap);
    }
  }
  private replaceClientProvider(
    resumed: boolean,
    idleClosed: boolean,
    welcome: () => void,
  ): boolean {
    // A replacement browser cannot resume the previous peer's direct media session.
    if (this.options.live.negotiate && this.active) this.closeProvider('client_replaced');
    if (this.active) return false;
    if (!resumed || idleClosed || this.recovery.allow('client.resume', 'transport_lost', 'control'))
      this.openProvider(false, welcome, idleClosed);
    return true;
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
      this.recovery.delay(delay, () => this.openProvider(update, before, idleWake));
      return;
    }
    if (!reserveProvider(this.options.store, this.session.id, this.options.profile, idleWake)) {
      this.limit(idleWake ? 'wake_limit' : 'provider_limit');
      return;
    }
    this.turnPlayback.reset();
    this.guard.providerOpening();
    this.session = this.options.store.connect(this.session.id, 'provider', 'audio');
    this.active = true;
    recordProviderOpened(this.options, this.session.id);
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
      callId: this.guard.id,
      failed: (error) => {
        const [failure, details] = providerStartFailure(this.options, this.session, error);
        this.handleFailure(failure, 'provider.connect', details);
      },
    });
  }
  private prepareRetry(): boolean {
    this.closeProvider('error');
    if (this.stopped || !this.options.lease.current) return false;
    this.signal('reconnecting');
    return true;
  }
  private endRecovery(reason: Parameters<AudioChannel['stopRecovery']>[0], error: string): void {
    this.channel.stopRecovery(reason, this.session);
    this.finish('error', 'recovery.limit', error);
  }
  private closeProvider(reason: ProviderCloseReason): void {
    this.limits.close();
    this.context.close();
    this.recovery.close();
    const active = this.active;
    this.active = false;
    this.ready = false;
    this.renewingTransport = false;
    this.idle.providerClosed();
    if (active) {
      this.options.live.activity?.(false);
      recordProviderClose(this.options.store, this.session, reason);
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
  private event(event: LiveEvent): void {
    if (event.providerGen !== this.session.providerGen) return;
    if (!this.active) {
      if (event.type === 'rtc.close_requested') this.channel.send(JSON.stringify(event));
      recordInactiveProviderEvent(this.options.store, this.session.id, event);
      return;
    }
    if (event.type === 'audio') {
      this.output(event);
      return;
    }
    this.idle.deliveryEvent(event);
    const { store, resolved } = this.options;
    if (!recordLiveEvent(store, this.session.id, event, resolved.transport)) return;
    if (event.type === 'transportRenewed') {
      if (event.phase === 'started' && !this.recovery.allowTransportRenewal(event.reason)) return;
      this.renewingTransport = event.phase === 'started';
      this.ready = event.phase === 'completed';
      if (this.ready) this.readyWaiters.settle(true);
      this.channel.send(JSON.stringify(event));
      return;
    }
    if (
      event.type === 'rtc.disconnected' &&
      !this.recovery.allow('live.rtc.disconnected', 'transport_lost', 'control')
    )
      return;
    this.relayEvent(event);
  }
  private relayEvent(event: LiveEvent): void {
    this.rtc.event(event);
    if (event.type === 'transcript') {
      rememberTranscript(this.options.store, this.session.id, event);
      this.options.summary?.refresh(event.role === 'user' && Boolean(event.text.trim()));
      this.idle.activity();
    }
    this.guard.observe(event);
    this.turnPlayback.event(event);
    this.limits.usage(event);
    if (event.type === 'error' && event.code === 'fork_start_failed')
      return this.recovery.allow('live.error', event.code) ? this.openProvider(true) : undefined;
    if (event.type === 'sessionLimit') return this.limit(event.reason);
    if (event.type === 'outputInterrupted') {
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.interrupt();
      this.signal('provider_generation');
    }
    const failure = providerFailure(event);
    if (failure) return this.handleFailure(failure, `live.${event.type}`);
    this.channel.sendLive(event);
    this.context.event(event);
    if (event.type === 'paused') this.idle.observed('standby');
    if (event.type === 'resumed') this.idle.observed('active');
    if (event.type === 'ready') this.providerReady(event);
  }
  private handleFailure(failure: ProviderFailure, path: string, details?: string): void {
    if (failure === 'provider_expired') {
      if (this.guard.hasWork()) this.recovery.retry(failure, path);
      else this.endCall('provider_expired', 'provider_expired', path);
      return;
    }
    if (failure === 'rejected' || failure === 'ended') {
      const reason = failure === 'rejected' ? 'provider_unavailable' : 'provider_ended';
      this.signal(details ? 'instructions_too_long' : reason, details);
      this.finish('error', path, details ? 'instructions_too_long' : reason);
    } else if (failure !== 'command') {
      this.recovery.retry(failure, path, failure === 'go_away' ? 'handover' : 'loss');
    }
  }
  private providerReady(event: Extract<LiveEvent, { type: 'ready' }>): void {
    this.ready = true;
    this.guard.providerReady();
    this.readyWaiters.settle(true);
    this.recovery.ready(event.expiresAt);
    this.idle.ready();
    this.context.start();
    this.pendingLine = this.context.reentry(this.pendingLine, this.gap);
  }
  private output(event: Extract<LiveEvent, { type: 'audio' }>): void {
    const packet = outputPacket(event, this.session, this.options.store.voice.now(), this.options);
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
    this.channel.packet(packet, this.session);
  }
  private finish(reason: ProviderCloseReason, path: string, error: string = reason): void {
    if (this.claimed || this.active)
      this.channel.diagnose('voice.finished', path, error, this.options.lease.current);
    this.guard.close(reason !== 'shutdown' || path === 'conversation.switch');
    this.options.store.voice.detached(this.session.id);
    this.options.expireVoiceMessages?.();
    this.options.endSession?.();
    this.options.callState?.(false);
    this.options.summary?.close();
    this.stopped = true;
    this.idle.close();
    this.started = false;
    this.closeProvider(reason);
    this.away.clear();
    this.readyWaiters.settle(false);
    this.buffer.clear();
    this.channel.finish();
    if (this.claimed) this.options.store.voiceStatus(this.session.id, 'detached');
    this.claimed = false;
    this.options.callLifecycle?.finishCall?.();
  }
  private endCall(
    signal: 'call_ended' | 'provider_ended' | 'provider_expired' | 'silence_timeout' | 'time_limit',
    reason: ProviderCloseReason,
    path: string,
    error?: string,
  ): void {
    this.channel.stopRecovery(signal, this.session);
    this.finish(reason, path, error);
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
    this.channel.closePending();
    this.unsubscribe();
    this.idle.dispose();
  }
}
