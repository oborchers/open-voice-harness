import type {
  AudioControl,
  AudioKey,
  CallControlInput,
  ProviderCloseReason,
  AudioRelay,
  ClientLink,
} from '@ovh/core/contracts';
import { WorkSignal } from './work-signal';
import { VoiceContinuation } from './voice-continuation';
import { AwayDeadline } from './away-deadline';
import { RtcRelay } from './rtc-relay';
import {
  controlGeneration,
  powerSignal,
  voicePresence,
  connectionSignal,
  recordPlaybackControl,
  VoiceReadyWaiters,
  recordStartFailure,
  doneSignal,
} from './relay-output';
import { VoiceRefresh } from './voice-refresh';
import { isTaskUpdates } from './voice-task-progress';
import { VoiceKeys } from './voice-keys';
import { VoiceIdle } from './voice-idle';
import { VoiceLimits } from './voice-limits';
import { CallGuard, CallOwnerMismatch } from './call-guard';
import { ProviderRecovery } from './provider-recovery';
import { captureBrowserOutput } from './hearing-capture';
import { AudioChannel, AudioFrameError } from './audio-channel';

import { CallState, type CallRuntime, type RelayOptions } from './call/state';
import { hello } from './call/handshake';
import { openProvider, closeProvider, prepareRetry } from './call/provider-session';
import { event as eventHandler } from './call/live-events';

export type { RelayOptions } from './call/state';

export class VoiceRelay implements AudioRelay {
  private readonly state = new CallState();
  private readonly call: CallRuntime;
  private readonly idle: VoiceIdle;
  private readonly context: VoiceRefresh;
  private readonly channel: AudioChannel;
  private readonly readyWaiters = new VoiceReadyWaiters();
  private readonly limits: VoiceLimits;
  private readonly guard: CallGuard;
  private readonly recovery: ProviderRecovery;
  private readonly away: AwayDeadline;
  private readonly unsubscribe: () => void;
  private readonly rtc: RtcRelay;
  private readonly work: WorkSignal;
  private readonly continuation: VoiceContinuation;
  private readonly keys: VoiceKeys;
  constructor(private readonly options: RelayOptions) {
    this.channel = new AudioChannel(options, {
      status: () => ({ active: this.state.active, ready: this.state.ready }),
      control: (control, link) =>
        control.type === 'leaving' ? this.leave(link) : this.control(control, link),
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
    this.recovery = this.providerRecovery();
    this.context = new VoiceRefresh(options, () => this.guard.holdAttention());
    this.state.session = options.store.session(options.sessionId);
    this.rtc = new RtcRelay({
      live: options.live,
      send: (data) => this.channel.send(data),
      startup: (phase) => options.store.recordEvent(options.sessionId, 'call.startup', { phase }),
      state: () => ({
        session: this.state.session,
        active: this.state.active,
        link: options.lease.current,
      }),
      disconnected: () => {
        this.recovery.unstable();
        this.state.ready = false;
        this.context.close();
      },
      retry: () =>
        this.recovery.retry(
          'WebRTC negotiation or media connection failed',
          'rtc.control',
          'control',
        ),
    });
    this.continuation = this.voiceContinuation();
    this.idle = this.voiceIdle();
    this.work = this.workSignal();
    this.keys = new VoiceKeys(options);
    this.call = {
      work: this.work,
      continuation: this.continuation,
      options,
      state: this.state,
      channel: this.channel,
      idle: this.idle,
      context: this.context,
      readyWaiters: this.readyWaiters,
      limits: this.limits,
      guard: this.guard,
      recovery: this.recovery,
      away: this.away,
      rtc: this.rtc,
      signal: (reason, message) => this.signal(reason, message),
      interrupt: (reason, confirmedSpeech) => this.interrupt(reason, confirmedSpeech),
      limit: (reason) => this.limit(reason),
    };
    this.unsubscribe = options.live.subscribe((event) => {
      eventHandler(this.call, event);
      this.work.observe(event);
      if (event.type === 'ready') this.keys.flush();
    });
  }
  private workSignal(): WorkSignal {
    const { store, sessionId, live, scheduler, lease } = this.options;
    return new WorkSignal({
      store,
      sessionId,
      live,
      scheduler,
      setting: this.options.workingSound,
      attached: () => this.state.started && !this.state.stopped && lease.current !== undefined,
      send: (data) => this.channel.send(data),
    });
  }
  private voiceContinuation(): VoiceContinuation {
    const { store, sessionId: id, profile } = this.options;
    return new VoiceContinuation({
      store,
      id,
      profile,
      scheduler: this.options.scheduler,
      ready: () => this.state.ready,
      ask: (line, gap, admit) => this.context.resume(line, gap, admit),
    });
  }
  private voiceIdle(): VoiceIdle {
    const options = this.options;
    return new VoiceIdle({
      store: options.store,
      id: options.sessionId,
      live: options.live,
      profile: options.profile,
      scheduler: options.scheduler,
      ...(options.attention ? { attention: options.attention } : {}),
      state: () => ({
        ready: this.state.ready,
        active: this.state.active,
        away: this.state.awayAt !== undefined,
        started: this.state.started,
      }),
      stopPlayback: () => {
        this.state.session = options.store.connect(this.state.session.id, 'playback');
        this.interrupt();
        this.signal('provider_generation');
      },
      hangUp: () => this.endCall('call_ended', 'user_ended', 'call.tool'),
      pause: () => this.context.bridge(),
      holdAttention: () => this.guard.holdAttention() || this.continuation.holding(),
      closeProvider: () => closeProvider(this.call, 'idle_policy'),
      openProvider: () => openProvider(this.call, true, undefined, true),
      signal: (power) => this.channel.send(powerSignal(power, this.state.session.providerGen)),
    });
  }
  private providerRecovery(): ProviderRecovery {
    return new ProviderRecovery(this.options, {
      mayRecover: (kind) => this.guard.mayRecover(kind),
      declined: (path, failure) => this.endCall('provider_ended', 'error', path, failure),
      diagnose: (error, path, attempt) =>
        this.channel.diagnose('provider.retry', path, error, this.options.lease.current, {
          count: attempt,
        }),
      prepare: () => prepareRetry(this.call),
      open: () => openProvider(this.call, true),
      expired: () => this.recovery.failure('provider_expired', 'provider.expiry'),
      hasWork: () => this.guard.hasWork(),
      endExpired: (path) => this.endCall('provider_expired', 'provider_expired', path),
      terminal: (reason, path, details) => {
        this.signal(reason, details);
        this.finish('error', path, reason);
      },
    });
  }
  get callActive(): boolean {
    return this.state.active || (this.state.claimed && !this.state.stopped);
  }
  endByOperator(owner?: string, id?: string): boolean {
    if (!this.callActive || (id && !this.guard.matches(owner, id))) return false;
    if (owner !== undefined && !this.guard.ownedBy(owner)) throw new CallOwnerMismatch();
    this.endCall('call_ended', 'user_ended', 'call.end');
    return true;
  }
  /** Acts on the running call. A spoken hang-up of the model lets its last words play first. */
  controlCall(action: CallControlInput['action'], spoken = false): boolean {
    if (isTaskUpdates(action)) {
      if (this.callActive) this.idle.taskUpdates(action === 'task_updates_on');
      return this.callActive;
    }
    if (action !== 'hang_up') {
      const key: AudioKey = { type: 'key', action };
      return this.channel.send(JSON.stringify(key));
    }
    if (!this.callActive) return false;
    if (spoken) this.idle.hangUp.request();
    else this.endCall('call_ended', 'user_ended', 'call.tool');
    return true;
  }
  /** A call control of the model itself, which therefore knows what it turned off. */
  modelControlCall(action: CallControlInput['action'], spoken: boolean): boolean {
    const accepted = this.controlCall(action, spoken);
    if (accepted && action !== 'hang_up' && !isTaskUpdates(action)) this.keys.pressed(action);
    return accepted;
  }
  readonly doneSound = () => doneSignal(this.guard, () => this.callActive, this.state, this.work);
  /** The model has the result of its call control, so a requested hang-up may take effect. */
  toolResultDelivered(): void {
    this.idle.hangUp.delivered();
  }
  describeCall = (owner: string) =>
    this.guard.describe(owner, this.voiceStatus.state, this.away.reloadRemainingMs);
  typedActivity(userInput: boolean): void {
    if (userInput) this.continuation.superseded();
    this.guard.activity(userInput);
  }
  get voiceStatus() {
    const attached =
      this.state.started &&
      !this.state.stopped &&
      this.options.lease.current &&
      this.state.awayAt === undefined;
    const since = attached ? this.options.store.voice.since(this.state.session.id) : undefined;
    return voicePresence(since, this.idle.power, this.state.active && this.state.ready);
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
    if (this.state.stopped) return;
    // A requested hang-up does not wait for the browser to return.
    if (this.idle.hangUp.requested) return this.endCall('call_ended', 'user_ended', 'call.tool');
    this.guard.away();
    this.options.store.voice.detached(this.state.session.id);
    this.state.started = false;
    this.continuation.lost();
    this.idle.away();
    this.options.live.activity?.(false);
    this.state.awayAt = this.options.store.voice.now();
    this.state.awayProviderGen = this.state.session.providerGen;
    this.options.store.voice.away(this.state.session.id);
    this.options.store.voiceStatus(this.state.session.id, 'client_away');
    const timed = this.away.start((tab) => {
      if (tab) return this.finish('tab_closed', 'leave.expired');
      this.options.expireVoiceMessages?.();
      this.options.endSession?.();
      closeProvider(this.call, 'client_away');
      this.options.store.voiceStatus(this.state.session.id, 'detached');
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
    this.channel.send(JSON.stringify(connectionSignal(this.state.session, reason, message)));
  }
  receive(link: ClientLink, data: string | Uint8Array): void {
    this.channel.receive(link, data);
  }
  private hangUp(reason?: string): void {
    if (reason)
      recordStartFailure(this.options.store, this.state.session.id, {
        callId: this.guard.id,
        reason,
      });
    this.finish('user_ended', 'receive.control.finish');
  }
  private control(control: Exclude<AudioControl, { type: 'leaving' }>, link: ClientLink): void {
    if (control.type === 'hello') return hello(this.call, control, link);
    if (!this.state.started || link !== this.options.lease.current)
      throw new AudioFrameError('Control before hello');
    if (control.type === 'finish') return this.hangUp(control.startFailure);
    const g = controlGeneration(control);
    if (
      !this.options.store.accepts(this.state.session.id, {
        clientGen: g.clientGen,
        providerGen: g.providerGen,
      })
    )
      return;
    if (control.type === 'keep_call') return this.guard.keepCall();
    if (control.type === 'hearing_pcm')
      return captureBrowserOutput(this.options, this.state.session, control, link);
    if (this.idle.powerControl(control, this.state.session.playbackEpoch)) return;
    if (this.rtc.control(control, link)) return;
    if (control.type === 'clear') {
      if (control.playbackEpoch <= this.state.session.playbackEpoch) return;
      if (control.playbackEpoch !== this.state.session.playbackEpoch + 1)
        throw new AudioFrameError('Playback epoch advanced by more than one');
      this.state.session = this.options.store.connect(this.state.session.id, 'playback');
      this.interrupt(control.reason, control.speechEvidence === 'transcript');
      this.recordControl(control);
    } else if (g.playbackEpoch === this.state.session.playbackEpoch) {
      this.recordControl(control);
    }
  }
  private recordControl(control: AudioControl): void {
    if (control.type === 'activity') {
      this.idle.activity(control.speaking);
      if (this.state.ready) this.options.live.activity?.(control.speaking);
    }
    if (control.type === 'diagnostic' && control.microphoneState)
      this.guard.microphone(control.microphoneState);
    if (control.type === 'call_start' && /^ready_tone_(ended|skipped)$/.test(control.mark.phase))
      this.options.live.readyToneEnded?.();
    this.idle.playback(control);
    this.continuation.control(control);
    recordPlaybackControl(this.options.store, this.state.session.id, control, this.options.live);
    if (control.type === 'receipt' && this.state.active)
      this.options.store.voice.budget(this.state.session.id, true);
  }

  private endRecovery(reason: Parameters<AudioChannel['stopRecovery']>[0], error: string): void {
    this.channel.stopRecovery(reason, this.state.session);
    this.finish('error', 'recovery.limit', error);
  }

  private limit(reason = 'limit'): void {
    this.signal(reason);
    this.finish(reason === 'cost_limit' ? 'cost_limit' : 'time_limit', 'voice.limit', reason);
  }
  private interrupt(reason?: 'speech' | 'manual' | 'device', confirmedSpeech?: boolean): void {
    this.idle.interrupted(reason, confirmedSpeech);
    this.options.store.recordEvent(this.state.session.id, 'playback.interrupted', {
      status: 'interrupted',
    });
  }

  private finish(reason: ProviderCloseReason, path: string, error: string = reason): void {
    if (this.state.claimed || this.state.active)
      this.channel.diagnose('voice.finished', path, error, this.options.lease.current);
    this.guard.close(reason !== 'shutdown' || path === 'conversation.switch');
    this.options.store.voice.detached(this.state.session.id);
    this.options.expireVoiceMessages?.();
    this.options.endSession?.();
    this.options.callState?.(false);
    this.options.summary?.close();
    this.state.stopped = true;
    this.idle.close();
    this.continuation.reset();
    this.work.stop();
    this.keys.reset();
    this.state.started = false;
    closeProvider(this.call, reason);
    this.away.clear();
    this.readyWaiters.settle(false);
    this.channel.finish();
    if (this.state.claimed) this.options.store.voiceStatus(this.state.session.id, 'detached');
    this.state.claimed = false;
    this.options.callLifecycle?.finishCall?.();
  }
  private endCall(
    signal: 'call_ended' | 'provider_ended' | 'provider_expired' | 'silence_timeout' | 'time_limit',
    reason: ProviderCloseReason,
    path: string,
    error?: string,
  ): void {
    this.channel.stopRecovery(signal, this.state.session);
    this.finish(reason, path, error);
  }
  endForSwitch(): void {
    this.signal('conversation_changed');
    this.close('conversation.switch');
  }
  get callState() {
    return { active: this.callActive, ready: this.state.active && this.state.ready };
  }
  readonly callId = (): string | undefined => this.guard.id;
  waitForReady(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || !this.callActive) return Promise.resolve(false);
    if (!this.state.ready && this.options.lease.current) this.idle.wake('attention');
    if (this.state.ready) return Promise.resolve(true);
    if (!this.callActive) return Promise.resolve(false);
    return this.readyWaiters.wait(signal);
  }
  close(path = 'runtime.shutdown'): void {
    this.finish('shutdown', path);
    this.channel.closePending();
    this.unsubscribe();
    this.work.close();
    this.keys.close();
    this.idle.dispose();
  }
}
