import { profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';

/** Local speech detection alone must never redirect the provider. */
export class VoiceInterruption {
  private pending = false;
  private stopId: string | undefined;
  private responseId: string | null = null;
  private stoppedResponseId: string | null = null;
  private cancel: (() => void) | undefined;
  private cancelLimit: (() => void) | undefined;
  private speaking = false;
  private recentTranscript:
    { time: number; providerGen: number; providerEventId: string | undefined } | undefined;
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      live: LiveAdapter;
      profile: RuntimeConfig['profile'];
      scheduler: Scheduler;
      confirmed(): void;
      abandoned(): void;
    },
  ) {}
  stop(reason: 'speech' | 'manual' | 'device' | undefined, playing: boolean): void {
    this.reset('superseded');
    if (reason === undefined) return;
    const session = this.options.store.session(this.options.id);
    this.stopId = `stop_${session.clientGen}_${session.providerGen}_${session.playbackEpoch}`;
    this.stoppedResponseId = this.responseId;
    this.log(playing ? 'stopped' : 'output_inactive', { reason: reason ?? 'unknown', playing });
    if (!playing) {
      this.reset('ignored');
      return;
    }
    this.pending = reason === 'speech';
    if (reason === 'manual') this.request(reason);
    if (this.pending) {
      this.cancelLimit = this.options.scheduler.after(15000, () =>
        this.reset('confirmation_limit'),
      );
      this.activity(this.speaking);
    }
  }
  activity(speaking?: boolean): void {
    if (speaking === undefined) return;
    this.speaking = speaking;
    if (!this.pending) return;
    this.cancel?.();
    this.cancel = speaking
      ? undefined
      : this.options.scheduler.after(8000, () => this.reset('confirmation_timeout'));
  }
  event(event: LiveEvent): void {
    if (event.type === 'ready') this.responseId = null;
    if (event.type === 'transcript' && event.role === 'assistant')
      this.responseId = event.responseId ?? null;
    // Transcript deltas can be the old answer's trailing fragments after a clear.
    // Only the client's explicit false-stop release can disprove a pending stop.
    if (event.type !== 'transcript' || event.role !== 'user' || !event.text.trim()) return;
    this.recentTranscript = {
      time: this.options.store.voice.now(),
      providerGen: event.providerGen,
      providerEventId: event.providerEventId,
    };
    if (this.pending) this.confirmRecentTranscript();
  }
  confirmRecentTranscript(): void {
    const transcript = this.recentTranscript;
    if (!this.pending) return;
    const session = this.options.store.session(this.options.id);
    if (
      !transcript ||
      transcript.providerGen !== session.providerGen ||
      this.options.store.voice.now() - transcript.time > 5000
    )
      return;
    this.recentTranscript = undefined;
    this.log('confirmed', { providerEventId: transcript.providerEventId ?? null });
    this.options.confirmed();
    this.request('speech');
    this.reset('completed');
  }
  reset(reason = 'reset'): void {
    if (this.stopId) this.log(reason);
    this.stopId = undefined;
    this.pending = false;
    this.cancel?.();
    this.cancel = undefined;
    this.cancelLimit?.();
    this.cancelLimit = undefined;
    this.options.abandoned();
  }
  private log(
    phase: string,
    extra: { [key: string]: import('@ovh/core/contracts').JsonValue } = {},
  ): void {
    this.options.store.recordEvent(this.options.id, 'live.interruption', {
      interruptionId: this.stopId!,
      responseId: this.stoppedResponseId,
      phase,
      ...extra,
    });
  }
  private request(reason: 'speech' | 'manual'): void {
    const { live, profile, store, id } = this.options;
    const instruction = profile.strings['interruption_instructions'];
    const interruptionId = this.stopId!;
    const accepted = instruction
      ? live.steer?.(profileText(instruction), {
          interruptionId,
          responseId: this.stoppedResponseId,
        })
      : false;
    store.recordEvent(id, 'live.interruption_requested', {
      reason,
      interruptionId,
      responseId: this.stoppedResponseId,
      accepted: accepted === true,
      instruction: instruction ?? null,
      bytes: instruction ? new TextEncoder().encode(instruction).length : 0,
      providerAcceptance: 'unknown',
    });
  }
}
