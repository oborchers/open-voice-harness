import type { Store } from '@ovh/core';
import type {
  AudioControl,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';
import { connectionNotice } from './voice-context';

/** A pause between two sentences still counts as speaking, as does a player that just closed. */
const speechGapMs = 1000;
/** How long other messages wait for a requested continuation to become audible. */
const replyMs = 8000;
/** The page reports each second how much arrived. A silence this recent is judged by it. */
const statsMs = 3000;
/** How long the words of something the caller just said may take to arrive as a transcript. */
const transcriptMs = 1500;

/**
 * A lost direct media connection is replaced by a new provider session, which says nothing by
 * itself. This remembers what the loss cut off and asks the model to go on, once, as soon as the
 * page reports that the caller can hear.
 */
export class VoiceContinuation {
  private playing = false;
  private quietSince = -Infinity;
  private speaking = false;
  /** Set while the words of a finished utterance are still due. */
  private cancelWords: (() => void) | undefined;
  /** The page lost its audio while the voice was speaking. */
  private halted = false;
  private unanswered = false;
  /** The voice fell silent because nothing arrived any more, not because it was done. */
  private starved = false;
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
      scheduler: Scheduler;
      ready: () => boolean;
      ask(line: string, gapMs: number, admit: () => boolean): void;
    },
  ) {}

  /** Other messages wait, so that they are not spoken over the continuation. */
  holding(): boolean {
    if (this.lostAt !== undefined) return true;
    return this.askedAt !== undefined && this.options.store.voice.now() - this.askedAt < replyMs;
  }

  /** The connection is about to be replaced. Reads what that cuts off before anything resets. */
  lost(gapMs = 0): void {
    const { store, id, enabled } = this.options;
    if (!enabled) return;
    const now = store.voice.now();
    // A continuation that was asked for and never heard is still owed.
    const cutOff =
      this.playing ||
      this.starved ||
      this.halted ||
      now - this.quietSince < speechGapMs ||
      this.unanswered ||
      this.askedAt !== undefined ||
      store.toolCallQueries.hasLiveCalls(id);
    this.revision++;
    this.playing = this.speaking = this.starved = this.halted = false;
    this.stopWaiting();
    this.quietSince = -Infinity;
    this.askedAt = this.audibleGen = undefined;
    if (cutOff) this.lostAt ??= now - gapMs;
    this.lostGen = store.session(id).providerGen;
  }

  /** The caller said or typed something new, or stopped the answer. Nothing older is taken up. */
  superseded(): void {
    this.revision++;
    this.halted = false;
    this.lostAt = this.askedAt = undefined;
    this.stopWaiting();
  }

  private stopWaiting(): void {
    this.cancelWords?.();
    this.cancelWords = undefined;
  }

  reset(): void {
    this.superseded();
    this.playing = this.speaking = this.unanswered = this.starved = false;
    this.quietSince = -Infinity;
  }

  event(event: LiveEvent): void {
    if (event.type !== 'transcript' || !event.text.trim()) return;
    this.unanswered = event.role === 'user';
    // The old session still hears and answers while only the page's connection is gone.
    if (event.providerGen <= this.lostGen) return;
    if (event.role === 'user') return this.superseded();
    // The model speaks already, so a request that waits in a queue is no longer wanted. Before
    // the page can hear, those words are lost and the continuation is still owed.
    this.revision++;
    if (this.heard()) this.lostAt = undefined;
  }

  /** The page reported running audio for the current provider session. */
  private heard(): boolean {
    return this.audibleGen === this.options.store.session(this.options.id).providerGen;
  }

  control(control: AudioControl): void {
    if (control.type === 'media_output') {
      if (control.playing) {
        this.askedAt = undefined;
        this.halted = false;
      } else if (this.playing) this.quietSince = this.options.store.voice.now();
      this.playing = control.playing;
    } else if (control.type === 'clear') {
      const speaking =
        this.playing || this.options.store.voice.now() - this.quietSince < speechGapMs;
      if (control.reason === 'device' && speaking) this.halted = true;
      this.playing = false;
      this.quietSince = -Infinity;
      // 'manual' is the caller's Stop. A page that loses its audio clears with 'device'.
      if (control.reason !== 'manual') return;
      this.unanswered = this.starved = false;
      this.superseded();
    } else if (control.type === 'webrtc_stats') {
      this.received(control.receiveBitrate);
    } else if (control.type === 'activity') {
      if (this.speaking && !control.speaking) this.awaitWords();
      this.speaking = control.speaking;
    } else if (control.type === 'audio_running') {
      this.audibleGen = control.providerGen;
      this.askWhenHeard();
    }
  }

  private received(bitrate: number | undefined): void {
    if (bitrate === undefined) return;
    const recent = this.playing || this.options.store.voice.now() - this.quietSince < statsMs;
    this.starved = bitrate === 0 && (this.starved || recent);
  }

  /** A transcript supersedes the continuation. A noise brings none, so it is asked after all. */
  private awaitWords(): void {
    if (this.lostAt === undefined) return;
    this.stopWaiting();
    this.cancelWords = this.options.scheduler.after(transcriptMs, () => {
      this.cancelWords = undefined;
      this.askWhenHeard();
    });
  }

  askWhenHeard(): void {
    const { store, id, profile, ready } = this.options;
    if (this.lostAt === undefined || this.speaking || this.cancelWords) return;
    // A provider that reattaches takes nothing. Its next ready asks again.
    if (!ready() || !this.heard()) return;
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
