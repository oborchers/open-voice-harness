import { idleDefaults, parseAudioControl } from '@ovh/core';
import type { Store } from '@ovh/core';
import { decodeAudio, encodeAudio } from '@ovh/core/contracts';
import type {
  AudioControl,
  ProviderCloseReason,
  AttentionSignal,
  AudioPacket,
  AudioRelay,
  AudioSignal,
  ClientLease,
  ClientLink,
  Digest,
  LiveAdapter,
  LiveConnect,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  Session,
  SessionId,
  PlaybackProgress,
} from '@ovh/core/contracts';
import { RtcRelay } from './rtc-relay';
import {
  outputPacket,
  welcomeFrame,
  audiblePacket,
  playbackPacket,
  rememberTranscript,
  recordProviderOpened,
} from './relay-output';
import { RecoveryBuffer } from './recovery-buffer';
import { restoration } from './summary-context';
import type { ConversationSummaryWorker } from './conversation-summary';
import { VoiceRefresh } from './voice-refresh';
import { resumeLine, voiceContext } from './voice-context';
import { VoiceIdle } from './voice-idle';

export interface RelayOptions {
  store: Store;
  sessionId: SessionId;
  live: LiveAdapter;
  lease: ClientLease;
  profile: RuntimeConfig['profile'];
  earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  input: () => LiveConnect;
  scheduler: Scheduler;
  digest: Digest;
  token: () => string;
  attention?: AttentionSignal;
  summary?: ConversationSummaryWorker | undefined;
  endSession?: () => void;
  callState?: (active: boolean) => void;
}
export class VoiceRelay implements AudioRelay {
  private session: Session;
  private readonly idle: VoiceIdle;
  private started = false;
  private active = false;
  private ready = false;
  private readonly context: VoiceRefresh;
  private stopped = false;
  private claimed = false;
  private attempts = 0;
  private awayAt: number | undefined;
  private awayProviderGen: number | undefined;
  private pendingLine: string | undefined;
  private gap = 0;
  private readonly pending = new Map<ClientLink, number>();
  private readonly buffer: RecoveryBuffer;
  private cancelLimit: (() => void) | undefined;
  private cancelGrace: (() => void) | undefined;
  private cancelBuffer: (() => void) | undefined;
  private cancelRetry: (() => void) | undefined;
  private cancelStable: (() => void) | undefined;
  private cancelExpiry: (() => void) | undefined;
  private readonly unsubscribe: () => void;
  private readonly rtc: RtcRelay;
  constructor(private readonly options: RelayOptions) {
    this.buffer = new RecoveryBuffer(
      Math.ceil((options.profile.recovery?.bufferSeconds ?? 5) * 24000),
    );
    this.context = new VoiceRefresh({
      store: options.store,
      id: options.sessionId,
      live: options.live,
      scheduler: options.scheduler,
      profile: options.profile,
    });
    this.session = options.store.snapshot(options.sessionId).session;
    this.rtc = new RtcRelay({
      live: options.live,
      send: (data) => this.send(data),
      state: () => ({ session: this.session, active: this.active, link: options.lease.current }),
      disconnected: () => {
        this.cancelStable?.();
        this.ready = false;
        this.context.close();
      },
      retry: () => this.retry(),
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
        this.welcomeTokenless();
      },
      pause: () => this.context.bridge(),
      closeProvider: () => this.closeProvider('idle_policy'),
      endSession: () => {
        this.signal('silence_timeout');
        this.finish('silence_timeout');
      },
      openProvider: () => this.openProvider(true, undefined, true),
      signal: (power) =>
        this.send(
          JSON.stringify({
            type: 'connection',
            reason: 'power',
            power,
            providerGen: this.session.providerGen,
          }),
        ),
    });
    const r = options.profile.recovery;
    if (
      (r?.bufferSeconds ?? 5) > (r?.briefAfterSeconds ?? 60) ||
      (r?.briefAfterSeconds ?? 60) > (r?.graceSeconds ?? 120)
    )
      throw new Error('Recovery thresholds must be ordered');
    this.unsubscribe = options.live.subscribe((event) => this.event(event));
  }
  get callActive(): boolean {
    return this.active || (this.claimed && !this.stopped);
  }
  attach(link: ClientLink): void {
    this.pending.set(link, this.options.store.snapshot(this.session.id).session.clientGen);
  }
  revoke(link: ClientLink): void {
    this.pending.delete(link);
    if (link === this.options.lease.current) this.finish('user_ended');
  }
  detach(link: ClientLink): void {
    this.pending.delete(link);
    if (!this.options.lease.detach(link) || this.stopped) return;
    this.started = false;
    this.idle.away();
    this.awayAt = this.now();
    this.awayProviderGen = this.session.providerGen;
    this.options.store.voice.away(this.session.id);
    this.options.store.voiceStatus(this.session.id, 'client_away');
    this.cancelBuffer?.();
    this.cancelGrace?.();
    this.cancelBuffer = this.options.scheduler.after(this.bufferMs() + 1, () => this.interrupt());
    this.cancelGrace = this.options.scheduler.after(
      (this.options.profile.recovery?.graceSeconds ?? 120) * 1000 + 1,
      () => {
        this.closeProvider('client_away');
        this.options.store.voiceStatus(this.session.id, 'detached');
        this.options.callState?.(false);
      },
    );
  }
  private now(): number {
    return this.options.store.voice.now();
  }
  private bufferMs(): number {
    return (this.options.profile.recovery?.bufferSeconds ?? 5) * 1000;
  }
  private signal(reason: string): void {
    const signal: AudioSignal = {
      type: 'connection',
      reason,
      providerGen: this.session.providerGen,
    };
    this.send(JSON.stringify(signal));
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
    try {
      if (typeof data === 'string') this.control(parseAudioControl(JSON.parse(data)), link);
      else if (this.started && link === this.options.lease.current) {
        const frame = decodeAudio(data);
        const { clientGen, providerGen, playbackEpoch } = frame.header;
        if (this.idle.input(frame)) return;
        if (
          this.ready &&
          this.options.store.accepts(this.session.id, { clientGen, providerGen, playbackEpoch })
        )
          this.options.live.sendAudio(frame);
      } else throw new Error('Audio before hello');
    } catch {
      this.reject(link, 'invalid_audio_control');
    }
  }
  private reject(link: ClientLink, reason: string): void {
    link.send(
      JSON.stringify({ type: 'connection', reason, providerGen: this.session.providerGen }),
    );
    this.pending.delete(link);
    if (link === this.options.lease.current) this.finish();
    else link.close();
  }
  private control(control: AudioControl, link: ClientLink): void {
    if (control.type === 'hello') {
      this.hello(control, link);
      return;
    }
    if (control.type === 'finish') {
      if (link === this.options.lease.current) this.finish('user_ended');
      else this.reject(link, 'invalid_audio_control');
      return;
    }
    if (!this.started || link !== this.options.lease.current)
      throw new Error('Control before hello');
    const g = control.type === 'receipt' ? control.progress : control;
    if (
      !this.options.store.accepts(this.session.id, {
        clientGen: g.clientGen,
        providerGen: g.providerGen,
      })
    )
      return;
    if (this.idle.powerControl(control, this.session.playbackEpoch)) return;
    if (this.rtc.control(control, link)) return;
    if (control.type === 'clear') {
      if (control.playbackEpoch <= this.session.playbackEpoch) return;
      if (control.playbackEpoch !== this.session.playbackEpoch + 1)
        throw new Error('Invalid epoch');
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.interrupt(control.reason);
      this.recordControl(control);
    } else if (g.playbackEpoch === this.session.playbackEpoch) {
      this.recordControl(control);
      if (control.type === 'receipt') this.played(control.progress);
    }
  }
  private played(progress: PlaybackProgress): void {
    this.options.live.reportPlayed(progress);
    this.idle.receipt(progress);
    if (this.active) this.options.store.voice.budget(this.session.id, true);
  }
  private recordControl(control: AudioControl): void {
    if (control.type === 'activity') this.idle.activity(control.speaking);
    this.idle.playback(control);
    this.options.store.recordEvent(this.session.id, `playback.${control.type}`, control);
    if (control.type === 'diagnostic' && control.microphoneState)
      this.options.store.recordEvent(this.session.id, 'microphone.state', {
        state: control.microphoneState,
        reason: control.microphoneReason ?? 'device_state',
      });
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
    previous?.send(
      JSON.stringify({
        type: 'connection',
        reason: 'taken_over',
        providerGen: this.session.providerGen,
      }),
    );
    this.options.lease.attach(link);
    this.pending.delete(link);
    this.session = claim.session;
    this.stopped = false;
    this.started = true;
    const idleClosed = this.idle.power === 'closed';
    this.idle.start();
    this.cancelGrace?.();
    this.cancelBuffer?.();
    const short = this.canResume(control, claim);
    if (!short) {
      this.interrupt();
      this.session = this.options.store.connect(this.session.id, 'playback');
    }
    const threshold = (this.options.profile.recovery?.briefAfterSeconds ?? 60) * 1000;
    this.pendingLine =
      claim.gap > this.bufferMs()
        ? this.options.profile.strings[claim.gap >= threshold ? 'resume_brief' : 'resume_gap']
        : undefined;
    this.awayAt = undefined;
    // A replacement browser cannot resume the previous peer's direct media session.
    if (this.options.live.negotiate && this.active) this.closeProvider('client_replaced');
    if (!this.active)
      this.openProvider(false, () => this.welcome(token, claim.resumed), idleClosed);
    else {
      this.welcome(token, claim.resumed);
      if (this.ready) {
        this.send(JSON.stringify({ type: 'ready', providerGen: this.session.providerGen }));
        if (short) this.replay(control.lastPlayed);
        this.reentry(claim.gap);
      }
      return;
    }
  }
  private canResume(
    control: Extract<AudioControl, { type: 'hello' }>,
    claim: ReturnType<Store['claimVoice']>,
  ): boolean {
    return (
      claim.resumed &&
      claim.gap <= this.bufferMs() &&
      this.active &&
      (this.awayProviderGen === undefined || this.awayProviderGen === this.session.providerGen) &&
      this.buffer.covers(control.lastPlayed)
    );
  }
  private welcome(token: string, resumed: boolean): void {
    const { profile, earconAssets } = this.options;
    this.send(JSON.stringify(welcomeFrame(this.session, profile, token, resumed, earconAssets)));
  }

  private openProvider(update: boolean, before?: () => void, idleWake = false): void {
    this.closeProvider('renewal');
    this.buffer.clear();
    const spent = this.options.store.voice.budget(this.session.id, false);
    const remaining = (this.options.profile.max_session_seconds ?? 7200) * 1000 - spent;
    if (remaining <= 0) {
      this.limit();
      return;
    }
    if (!this.options.lease.current) return;
    const recovery = this.options.profile.recovery;
    const delay = this.options.store.voice.connectionDelay(
      this.session.id,
      (recovery?.renewalMinSeconds ?? 5) * 1000,
    );
    if (delay > 0) {
      this.cancelRetry = this.options.scheduler.after(delay, () =>
        this.openProvider(update, before, idleWake),
      );
      return;
    }
    if (!this.reserveProvider(idleWake)) {
      this.limit(idleWake ? 'wake_limit' : 'provider_limit');
      return;
    }
    this.session = this.options.store.connect(this.session.id, 'provider');
    this.active = true;
    recordProviderOpened(this.options.store, this.session.id, this.options.live);
    this.ready = false;
    this.options.store.voice.budget(this.session.id, true);
    this.cancelLimit = this.options.scheduler.after(remaining, () => this.limit());
    if (update) {
      this.signal('reconnecting');
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.welcomeTokenless();
    }
    before?.();
    try {
      this.options.live.connect({
        ...this.options.input(),
        providerGen: this.session.providerGen,
        ...(this.options.profile.idle ? { idle: this.options.profile.idle } : {}),
        stateBrief: voiceContext(this.options.store, this.session.id),
        ...restoration(this.options.store, this.session.id, this.options.profile),
      });
    } catch {
      this.retry();
    }
  }
  private reserveProvider(idleWake: boolean): boolean {
    const { store, profile } = this.options;
    return idleWake
      ? store.voice.reserveIdleProvider(
          this.session.id,
          profile.idle?.maxWakesPerHour ?? idleDefaults.maxWakesPerHour,
        )
      : store.voice.reserveProvider(this.session.id, profile.recovery?.maxRenewals ?? 12);
  }
  private welcomeTokenless(): void {
    // Provider replacement changes generations without rotating client ownership.
    this.send(
      JSON.stringify({
        type: 'connection',
        reason: 'provider_generation',
        providerGen: this.session.providerGen,
        playbackEpoch: this.session.playbackEpoch,
      }),
    );
  }
  private retry(): void {
    this.closeProvider('error');
    if (this.stopped || !this.options.lease.current) return;
    if (++this.attempts > 3) {
      this.signal('provider_unavailable');
      this.finish();
      return;
    }
    this.signal('reconnecting');
    this.cancelRetry = this.options.scheduler.after(250 * 2 ** (this.attempts - 1), () =>
      this.openProvider(true),
    );
  }
  private closeProvider(reason: ProviderCloseReason): void {
    this.cancelStable?.();
    this.cancelStable = undefined;
    this.cancelLimit?.();
    this.cancelExpiry?.();
    this.context.close();
    this.cancelRetry?.();
    this.cancelLimit = this.cancelExpiry = this.cancelRetry = undefined;
    const active = this.active;
    this.active = false;
    this.ready = false;
    this.idle.interrupted();
    if (active) {
      this.options.store.voice.budget(this.session.id, false);
      this.options.store.recordEvent(this.session.id, 'provider.close_requested', { reason });
      this.options.live.close(reason);
    }
  }
  private limit(reason = 'limit'): void {
    this.signal(reason);
    this.finish('time_limit');
  }
  private interrupt(reason?: 'speech' | 'manual' | 'device'): void {
    this.idle.interrupted(reason);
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
      if (['usage', 'closed', 'rtc.close_requested'].includes(event.type))
        this.options.store.recordEvent(this.session.id, `live.${event.type}`, event);
      return;
    }
    if (event.type === 'audio') {
      this.output(event);
      return;
    }
    this.idle.deliveryEvent(event);
    this.options.store.recordEvent(this.session.id, `live.${event.type}`, event);
    this.rtc.event(event);
    if (event.type === 'transcript') {
      rememberTranscript(this.options.store, this.session.id, event);
      this.options.summary?.refresh();
      this.idle.activity();
    }
    if (event.type === 'sessionLimit') return this.limit(event.reason);
    if (event.type === 'outputInterrupted') {
      this.session = this.options.store.connect(this.session.id, 'playback');
      this.interrupt();
      this.welcomeTokenless();
    }
    if (event.type === 'closed' || event.type === 'error') {
      this.retry();
      return;
    }
    this.send(JSON.stringify(event));
    this.context.event(event);
    if (event.type === 'paused') this.idle.observed('standby');
    if (event.type === 'resumed') this.idle.observed('active');
    if (event.type === 'ready') this.providerReady(event);
  }
  private providerReady(event: Extract<LiveEvent, { type: 'ready' }>): void {
    this.ready = true;
    this.stability();
    this.idle.ready();
    this.cancelExpiry?.();
    if (event.expiresAt !== undefined) {
      const delay = event.expiresAt * 1000 - this.now();
      this.cancelExpiry = this.options.scheduler.after(Math.max(0, delay), () => {
        if (delay <= 0) this.retry();
        else this.openProvider(true);
      });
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
    const packet = outputPacket(event, this.session);
    if (
      !this.options.live.negotiate &&
      audiblePacket(packet, this.options.profile.player?.outputSilenceRms ?? 0.001)
    )
      this.idle.output();
    this.options.store.recordEvent(this.session.id, 'playback.received', {
      segment: event.segment,
      position: event.position,
      samples: packet.samples.length,
      playbackEpoch: this.session.playbackEpoch,
    });
    // Sideband reflection is an activity observation, never device playout evidence.
    if (this.options.live.negotiate) return;
    if (this.awayAt === undefined || this.now() - this.awayAt <= this.bufferMs())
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
  private finish(reason: ProviderCloseReason = 'error'): void {
    this.options.endSession?.();
    this.options.callState?.(false);
    this.options.summary?.close();
    this.stopped = true;
    this.idle.close();
    this.started = false;
    this.closeProvider(reason);
    this.cancelGrace?.();
    this.cancelBuffer?.();
    this.cancelGrace = this.cancelBuffer = undefined;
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
    this.close();
  }
  get callState() {
    return { active: this.started && !this.stopped, ready: this.active && this.ready };
  }
  close(): void {
    this.finish('shutdown');
    for (const link of this.pending.keys()) link.close();
    this.pending.clear();
    this.unsubscribe();
    this.idle.dispose();
  }
}
