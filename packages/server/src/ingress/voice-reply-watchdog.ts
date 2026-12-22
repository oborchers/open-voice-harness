import { profileText } from '@ovh/core';
import { voiceTurnRecovery } from './voice-turn-recovery';
import type { Store } from '@ovh/core';
import type {
  AudioControl,
  LiveAdapter,
  LiveEvent,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';

/** Live has no final input turn. Local activity and transcript quiet are estimates. */
export class VoiceReplyWatchdog {
  private cancel: (() => void) | undefined;
  private pending = false;
  private speaking = false;
  private turn: number | undefined;
  /** Work ran when this turn began, so its further tool calls answer an earlier request. */
  private overlapsWork = false;
  /** Local activity marked the start of the turn, so its snapshot beats the later transcript. */
  private heardStart = false;
  private get working(): boolean {
    const { live, store, id } = this.options;
    return live.immediateWork === true || store.toolCallQueries.hasLiveCalls(id);
  }
  private get recovery() {
    return voiceTurnRecovery(this.options.store, this.options.id);
  }
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      instruction: string | undefined;
      state(): { ready: boolean; away: boolean; active: boolean };
    },
  ) {}
  activity(speaking?: boolean): void {
    if (speaking === undefined) return;
    if (speaking && !this.speaking) {
      this.overlapsWork = this.working;
      this.heardStart = true;
    }
    this.speaking = speaking;
    this.recovery.activity(speaking);
    this.cancel?.();
    this.cancel = undefined;
    if (!speaking && this.pending) this.arm('client_activity');
  }
  event(event: LiveEvent): void {
    if (event.type === 'transcript' && event.role === 'user' && event.text.trim()) {
      this.request(event);
    } else if (event.type === 'transcript' && event.role === 'assistant' && event.text.trim()) {
      this.recovery.output(event.providerTiming?.endMs);
      this.output();
    } else if (event.type === 'toolRequested') {
      // Without a pending turn there is no wait to satisfy, and its transcript may still arrive.
      if (this.pending && !this.overlapsWork) this.output();
    } else if (['ready', 'closed', 'rtc.disconnected', 'paused'].includes(event.type)) {
      this.reset();
    }
  }
  private request(event: LiveEvent): void {
    const turn = this.recovery.user(event);
    if (turn === undefined) return;
    if (turn !== this.turn && !this.heardStart) this.overlapsWork = this.working;
    this.heardStart = false;
    this.turn = turn;
    this.pending = true;
    if (!this.speaking) this.arm('transcript_quiet');
  }
  playback(control: AudioControl): void {
    if (control.type === 'media_output' && control.playing) this.output();
    if (control.type === 'clear' && control.reason !== 'speech') this.reset();
    if (
      control.type === 'diagnostic' &&
      control.microphoneState &&
      control.microphoneState !== 'on'
    )
      this.reset();
  }
  output(): void {
    this.recovery.output();
    this.cancel?.();
    this.cancel = undefined;
    this.pending = false;
  }
  reset(): void {
    this.output();
    this.speaking = false;
    this.overlapsWork = this.heardStart = false;
    this.turn = undefined;
    this.recovery.reset();
  }
  private arm(reason: 'client_activity' | 'transcript_quiet'): void {
    this.cancel?.();
    const o = this.options;
    if (!o.instruction || !o.live.steer) return;
    const stoppedAt = o.store.voice.now();
    this.cancel = o.scheduler.after(8000, () => {
      this.cancel = undefined;
      this.pending = false;
      const state = o.state();
      if (!state.ready || state.away || !state.active || this.speaking) return;
      if (this.turn === undefined || !this.recovery.claim(this.turn)) return;
      const accepted = o.live.steer?.(profileText(o.instruction!)) === true;
      o.store.recordEvent(o.id, 'live.reply_recovery', {
        reason,
        latencyMs: o.store.voice.now() - stoppedAt,
        accepted,
        providerAcceptance: 'unknown',
        pendingWork: this.working,
      });
    });
  }
}
