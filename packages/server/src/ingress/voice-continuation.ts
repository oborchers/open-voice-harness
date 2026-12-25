import type { Store } from '@ovh/core';
import type { AudioControl, LiveEvent, RuntimeConfig, SessionId } from '@ovh/core/contracts';
import { connectionNotice } from './voice-context';

/** A pause between two sentences still counts as speaking, as does a player that just closed. */
const speechGapMs = 1000;
/** How long a requested continuation may take to become audible. */
const replyMs = 5000;

/**
 * A lost direct media connection is replaced by a new provider session, which says nothing by
 * itself. This remembers what the loss cut off and asks the model to go on, once, as soon as the
 * page reports that the caller can hear.
 */
export class VoiceContinuation {
  private playing = false;
  private quietSince = -Infinity;
  private speaking = false;
  private unanswered = false;
  /** When the connection was lost, while a continuation waits for the audio. */
  private lostAt: number | undefined;
  /** Events of a later provider session than this one come from after the loss. */
  private lostGen = 0;
  private audibleGen: number | undefined;
  private askedAt: number | undefined;
  private revision = 0;

  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      enabled: boolean;
      profile: RuntimeConfig['profile'];
      ask(line: string, gapMs: number, admit: () => boolean): void;
    },
  ) {}

  /** A request to go on that the caller has not heard yet. */
  private unheard(): boolean {
    return this.askedAt !== undefined && this.options.store.voice.now() - this.askedAt < replyMs;
  }

  /** Other messages wait, so that they are not spoken over the continuation. */
  holding(): boolean {
    return this.lostAt !== undefined || this.unheard();
  }

  /** The connection is about to be replaced. Reads what that cuts off before anything resets. */
  lost(gapMs = 0): void {
    const { store, id, enabled } = this.options;
    if (!enabled) return;
    const now = store.voice.now();
    const cutOff =
      this.playing ||
      now - this.quietSince < speechGapMs ||
      this.unanswered ||
      this.unheard() ||
      store.toolCallQueries.hasLiveCalls(id);
    this.revision++;
    this.playing = this.speaking = false;
    this.quietSince = -Infinity;
    this.askedAt = this.audibleGen = undefined;
    if (cutOff) this.lostAt ??= now - gapMs;
    this.lostGen = store.session(id).providerGen;
  }

  /** The caller said or typed something new, or stopped the answer. Nothing older is taken up. */
  superseded(): void {
    this.revision++;
    this.lostAt = this.askedAt = undefined;
  }

  reset(): void {
    this.superseded();
    this.playing = this.speaking = this.unanswered = false;
    this.quietSince = -Infinity;
  }

  event(event: LiveEvent): void {
    if (event.type !== 'transcript' || !event.text.trim()) return;
    this.unanswered = event.role === 'user';
    // The old session still hears and answers while only the page's connection is gone.
    if (event.providerGen <= this.lostGen) return;
    if (event.role === 'user') this.superseded();
    else this.lostAt = undefined;
  }

  control(control: AudioControl): void {
    if (control.type === 'media_output') {
      if (control.playing) this.askedAt = undefined;
      else if (this.playing) this.quietSince = this.options.store.voice.now();
      this.playing = control.playing;
    } else if (control.type === 'clear') {
      // A page also clears its player while it reconnects. Only stopping a voice that plays
      // is the caller's Stop.
      if (control.reason === 'manual' && this.playing) {
        this.unanswered = false;
        this.superseded();
      }
      this.playing = false;
      this.quietSince = -Infinity;
    } else if (control.type === 'activity') {
      this.speaking = control.speaking;
      this.askWhenHeard();
    } else if (control.type === 'audio_running') {
      this.audibleGen = control.providerGen;
      this.askWhenHeard();
    }
  }

  private askWhenHeard(): void {
    const { store, id, profile } = this.options;
    if (this.lostAt === undefined || this.speaking) return;
    if (this.audibleGen !== store.session(id).providerGen) return;
    const now = store.voice.now();
    const gapMs = now - this.lostAt;
    this.lostAt = undefined;
    const line = connectionNotice(profile, gapMs);
    if (!line) return;
    this.askedAt = now;
    const revision = this.revision;
    store.recordEvent(id, 'playback.continuation', { gapMs });
    this.options.ask(line, gapMs, () => revision === this.revision);
  }
}
