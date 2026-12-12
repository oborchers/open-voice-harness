import { AttentionPlayback } from './attention-playback';
import { VoiceInterruption } from './voice-interruption';
import { externalEnvelope, IdlePolicy, profileText, idleDefaults } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  AudioPacket,
  LiveEvent,
  PlaybackProgress,
  AttentionSignal,
  AudioHeader,
  AudioControl,
  LiveAdapter,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';

export class VoiceIdle {
  private readonly delivery: AttentionPlayback | undefined;
  private readonly interruption: VoiceInterruption;
  private readonly policy: IdlePolicy;
  private readonly settings: typeof idleDefaults;
  private cancel: (() => void) | undefined;
  private readonly unsubscribe: (() => void) | undefined;
  private lastActivity: number;
  private lastAgentActivity = 0;
  private speaking = false;
  private outputPlaying = false;
  private outputObserved = false;
  private devicePlaying = false;
  private injecting = false;
  private pending: 'now' | 'pause' | 'silent' | undefined;
  private wakeAt: number | undefined;
  private firstAudio = false;
  private readyMeasured = false;
  private running = false;
  private unsupportedReported = false;
  private standbyRequested = false;
  private readonly queue: AudioPacket[] = [];
  private samples = 0;
  private origin: Pick<AudioHeader, 'clientGen' | 'providerGen' | 'playbackEpoch'> | undefined;
  power = 'active';
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      live: LiveAdapter;
      profile: RuntimeConfig['profile'];
      scheduler: Scheduler;
      attention?: AttentionSignal;
      state(): { ready: boolean; active: boolean; away: boolean; started: boolean };
      closeProvider(): void;
      endSession(): void;
      openProvider(): void;
      signal(power: string): void;
      stopPlayback?(): void;
      pause?(): void;
    },
  ) {
    this.delivery = options.attention?.take
      ? new AttentionPlayback({
          attention: options.attention,
          live: options.live,
          noticeInstructions: options.profile.strings['task_notice'],
        })
      : undefined;
    this.interruption = new VoiceInterruption({
      ...options,
      confirmed: () => this.delivery?.confirmInterruption(),
      abandoned: () => this.delivery?.abandonInterruption(),
    });
    this.settings = { ...idleDefaults, ...options.profile.idle };
    this.policy = new IdlePolicy(options.live.capabilities.idleCapabilities, options.profile.idle);
    this.lastActivity = this.now();
    this.unsubscribe = options.attention?.subscribe((priority) => {
      if (priority === 'now' || !this.pending || this.pending === 'silent') this.pending = priority;
      this.unsupportedReported = false;
      this.tick();
    });
  }
  private now(): number {
    return this.options.store.voice.now();
  }
  activity(speaking?: boolean): void {
    this.lastActivity = this.now();
    if (speaking !== undefined) this.speaking = speaking;
    this.interruption.activity(speaking);
  }
  start(): void {
    this.close();
    this.power = 'active';
    if (!this.pending && this.options.attention?.snapshot().count) this.pending = 'pause';
    this.lastActivity = this.now();
    this.transition('active');
    this.running = true;
    this.cancel = this.options.scheduler.after(250, () => this.loop());
  }
  private loop(): void {
    this.tick();
    if (!this.running) return;
    this.cancel = this.options.scheduler.after(250, () => this.loop());
  }
  private busy(): boolean {
    return (
      this.speaking ||
      (this.outputPlaying && !this.options.state().away) ||
      this.options.live.immediateWork === true ||
      this.options.store
        .calls(this.options.id)
        .some((call) => ['requested', 'running'].includes(call.state))
    );
  }
  private agentWorking(): boolean {
    return (
      this.settings.policy === 'active' &&
      this.options.store
        .records(this.options.id)
        .some(
          (record) =>
            record.id.startsWith('task_') &&
            ['queued', 'accepted', 'starting', 'running', 'waiting_input'].includes(record.state),
        )
    );
  }
  private decision(away: boolean) {
    const busy = this.busy();
    if (busy) this.activity();
    const agentWorking = this.agentWorking();
    if (agentWorking) this.lastAgentActivity = this.now();
    return this.policy.decide({
      quietSeconds: (this.now() - Math.max(this.lastActivity, this.lastAgentActivity)) / 1000,
      busy: busy || agentWorking,
      away,
      standby: this.power === 'standby' || this.standbyRequested,
      canStandby: this.options.live.power !== undefined,
      canDetect: (this.options.profile.detector?.implementation ?? 'silero') !== 'manual',
    });
  }
  private tick(): void {
    if (this.injecting) return;
    const o = this.options,
      state = o.state();
    if (!state.started && !state.away) return;
    this.deliverAtPause(state.away);
    if (!state.ready || this.power === 'closed' || this.power === 'waking') return;
    if (this.atPause(state.away)) o.pause?.();
    const decision = this.decision(state.away);
    if (decision === 'timeout') {
      this.transition('timeout');
      o.endSession();
    } else if (decision === 'closed') {
      this.transition('closed');
      o.closeProvider();
      o.signal('closed');
    } else if (decision === 'standby') this.standbyRequested = o.live.power?.('standby') === true;
  }
  private atPause(away: boolean): boolean {
    return (
      this.power === 'active' && !away && !this.busy() && this.now() - this.lastActivity >= 500
    );
  }
  private deliverAtPause(away: boolean): void {
    if (!this.pending || away) return;
    if (
      this.power === 'active' &&
      this.options.live.capabilities.contextInjection === 'unacknowledged'
    ) {
      this.deliver();
      return;
    }
    if (this.pending === 'silent') {
      if (this.power === 'active') this.deliver();
      return;
    }
    if (this.pending === 'now' || (!this.busy() && this.now() - this.lastActivity >= 500))
      this.deliver();
  }
  observed(power: string): void {
    this.standbyRequested = false;
    if (power === 'standby') {
      this.wakeAt = undefined;
      this.firstAudio = false;
      this.readyMeasured = false;
    }
    this.transition(power);
    this.options.signal(power);
    if (power === 'active') {
      if (this.wakeAt !== undefined && !this.firstAudio) this.recordReady();
      this.activity();
    }
  }
  powerControl(control: AudioControl, playbackEpoch: number): boolean {
    if (control.type === 'power') {
      if (control.state === 'wake' && control.playbackEpoch === playbackEpoch) this.wake();
      return true;
    }
    return false;
  }
  wake(trigger: 'speech' | 'attention' = 'speech'): void {
    if (this.power !== 'closed' && this.power !== 'standby') return;
    if (this.power === 'standby' && trigger === 'speech') {
      this.wakeAt ??= this.now();
      this.firstAudio = false;
      this.readyMeasured = false;
      return;
    }
    if (
      trigger === 'attention' &&
      this.options.store.voice.connectionDelay(
        this.options.id,
        this.settings.wakeMinSeconds * 1000,
      ) > 0
    )
      return;
    const session = this.options.store.snapshot(this.options.id).session;
    this.origin = {
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      playbackEpoch: session.playbackEpoch,
    };
    this.wakeAt = this.now();
    this.firstAudio = false;
    this.readyMeasured = false;
    this.transition('waking');
    this.options.signal('waking');
    this.options.openProvider();
  }
  input(packet: AudioPacket): boolean {
    if (!this.origin) return false;
    const o = this.options,
      h = packet.header;
    const current = o.store.accepts(o.id, {
      clientGen: h.clientGen,
      providerGen: h.providerGen,
      playbackEpoch: h.playbackEpoch,
    });
    const source =
      h.clientGen === this.origin.clientGen &&
      h.providerGen === this.origin.providerGen &&
      h.playbackEpoch === this.origin.playbackEpoch;
    if (!current && !source) return true;
    if (this.power !== 'waking') {
      if (current) {
        this.origin = undefined;
        return false;
      }
      this.forward(packet);
      return true;
    }
    const limit = this.settings.inputBufferSeconds * 24000;
    if (this.samples + packet.samples.length > limit) {
      o.store.recordEvent(o.id, 'wake.input_overflow', { samples: packet.samples.length });
      return true;
    }
    this.samples += packet.samples.length;
    this.queue.push(packet);
    return true;
  }
  private forward(packet: AudioPacket): void {
    const o = this.options,
      session = o.store.snapshot(o.id).session;
    if (
      !o.live.sendAudio({
        ...packet,
        header: {
          ...packet.header,
          providerGen: session.providerGen,
          playbackEpoch: session.playbackEpoch,
        },
      })
    )
      o.store.recordEvent(o.id, 'wake.input_rejected', { samples: packet.samples.length });
  }
  ready(): void {
    if (this.power === 'waking') {
      this.recordReady();
      this.transition('active');
      this.options.signal('active');
    }
    for (const packet of this.queue) this.forward(packet);
    this.queue.length = this.samples = 0;
    this.activity();
    if (this.pending) this.deliver();
  }
  private recordReady(): void {
    if (this.readyMeasured) return;
    this.readyMeasured = true;
    this.options.store.recordEvent(this.options.id, 'wake.ready', {
      latencyMs: this.now() - this.wakeAt!,
    });
  }
  output(): void {
    this.outputPlaying = true;
    this.activity();
    if (this.wakeAt === undefined || this.firstAudio) return;
    this.firstAudio = true;
    this.options.store.recordEvent(this.options.id, 'wake.first_output', {
      latencyMs: this.now() - this.wakeAt,
    });
  }
  playback(control: AudioControl): void {
    if (control.type === 'interruption_released') this.interruption.reset('released');
    if (control.type === 'media_output') {
      this.outputObserved = true;
      if (control.playing && this.options.live.negotiate) this.output();
      else if (control.playing || this.outputPlaying) this.activity();
      if (this.devicePlaying && !control.playing) this.delivery?.ended();
      this.devicePlaying = control.playing;
      this.outputPlaying = control.playing;
    }
    if (
      control.type === 'diagnostic' &&
      !this.outputObserved &&
      control.queueSamples !== undefined
    ) {
      this.outputPlaying = control.queueSamples > 0;
      if (this.outputPlaying) this.activity();
    }
    if (control.type === 'clear') this.outputPlaying = false;
  }
  private transition(power: string): void {
    this.power = power;
    this.options.store.recordEvent(this.options.id, `idle.${power}`, {});
  }
  away(): void {
    this.activity(false);
    this.delivery?.disconnected();
    this.options.store.recordEvent(this.options.id, 'idle.away', {});
  }
  private deliver(): void {
    const o = this.options,
      state = o.state();
    if (!state.active || this.power === 'standby') {
      if (this.pending === 'silent') return;
      if (this.policy.message(this.power === 'standby') === 'queued') {
        if (!this.unsupportedReported) o.signal('message_wake_unsupported');
        this.unsupportedReported = true;
        return;
      }
      if (this.power === 'closed' || this.policy.message(true) === 'reopen') {
        this.wake('attention');
        return;
      }
    }
    if (!state.ready || this.power === 'waking' || !this.pending) return;
    const priority = this.pending;
    this.pending = undefined;
    this.injecting = true;
    try {
      this.injectAttention(priority);
    } finally {
      this.injecting = false;
    }
  }
  /** Single injection boundary: a later delivery port can replace snapshot with take(priority) here. */
  private injectAttention(priority: 'now' | 'pause' | 'silent'): void {
    const o = this.options;
    if (this.delivery) {
      if (priority === 'now' && o.live.capabilities.contextInjection !== 'unacknowledged') {
        o.stopPlayback?.();
        this.outputPlaying = false;
      }
      this.delivery.inject(priority);
      this.activity();
      return;
    }
    const snapshot = o.attention?.snapshot();
    if (!snapshot?.count) return;
    const envelope = externalEnvelope(o.store, o.id, {
      source: 'attention',
      kind: 'state',
      id: `attention_${this.now()}`,
      time: new Date(this.now()).toISOString(),
      text: snapshot.summary,
    });
    if (o.live.inject(envelope, 'silent') === false) return;
    if (priority !== 'silent') this.announce(snapshot.count);
    this.activity();
  }
  private announce(count: number): void {
    const template = this.options.profile.strings['attention'];
    if (template)
      this.options.live.inject(
        profileText(template.replaceAll('{count}', String(count))),
        'spoken',
      );
  }
  deliveryEvent(event: LiveEvent): void {
    this.delivery?.event(event);
    this.interruption.event(event);
  }
  receipt(progress: PlaybackProgress): void {
    this.delivery?.receipt(progress);
  }
  interrupted(reason?: 'speech' | 'manual' | 'device'): void {
    this.interruption.stop(reason, this.outputPlaying);
    this.delivery?.interrupt(reason);
  }
  providerClosed(): void {
    this.interruption.stop(undefined, this.outputPlaying);
    this.delivery?.disconnected();
  }
  close(): void {
    this.interruption.reset();
    this.interruption.activity(false);
    this.running = false;
    this.origin = undefined;
    this.standbyRequested = false;
    this.cancel?.();
    this.cancel = undefined;
    this.queue.length = this.samples = 0;
    this.speaking = false;
    this.outputPlaying = false;
    this.outputObserved = false;
    this.devicePlaying = false;
  }
  dispose(): void {
    this.close();
    this.unsubscribe?.();
  }
}
