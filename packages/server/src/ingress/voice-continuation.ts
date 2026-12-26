import type { Store } from '@ovh/core';
import type {
  AudioControl,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';
import { UnheardAnswer } from './unheard-answer';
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
  /** The provider reported the end of its answer, so the silence that follows cuts nothing. */
  private done = false;
  /** When the connection was lost, while a continuation waits for the audio. */
  private lostAt: number | undefined;
  /** Events of a later provider session than this one come from after the loss. */
  private lostGen = 0;
  private audibleGen: number | undefined;
  private askedAt: number | undefined;
  /** The provider took no request. It is tried again, but nothing else waits for it. */
  private refused = false;
  private revision = 0;
  private readonly unheard = new UnheardAnswer();

  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      profile: RuntimeConfig['profile'];
      scheduler: Scheduler;
      ready: () => boolean;
      /** False when the provider did not take the request. */
      ask(line: string, gapMs: number, admit: () => boolean): boolean;
    },
  ) {}

  /** Other messages wait, so that they are not spoken over the continuation. */
  holding(): boolean {
    if (this.lostAt !== undefined) return !this.refused;
    return this.askedAt !== undefined && this.options.store.voice.now() - this.askedAt < replyMs;
  }

  /** The connection is about to be replaced. Reads what that cuts off before anything resets. */
  lost(gapMs = 0): void {
    const { store, id } = this.options;
    const now = store.voice.now();
    // A continuation that was asked for and never heard is still owed.
    const speech =
      this.playing || this.starved || this.halted || now - this.quietSince < speechGapMs;
    if (speech) this.unheard.cut(now - gapMs);
    else if (this.lostAt === undefined && this.askedAt === undefined) this.unheard.complete();
    const cutOff =
      speech ||
      this.unanswered ||
      this.askedAt !== undefined ||
      store.toolCallQueries.hasLiveCalls(id);
    this.revision++;
    this.playing = this.speaking = this.starved = this.halted = this.done = false;
    this.stopWaiting();
    this.quietSince = -Infinity;
    this.askedAt = this.audibleGen = undefined;
    this.refused = false;
    if (cutOff) this.lostAt ??= now - gapMs;
    this.lostGen = store.session(id).providerGen;
  }

  /** The caller said or typed something new, or stopped the answer. Nothing older is taken up. */
  superseded(): void {
    this.revision++;
    this.halted = this.refused = false;
    this.lostAt = this.askedAt = undefined;
    this.unheard.clear();
    this.stopWaiting();
  }

  private stopWaiting(): void {
    this.cancelWords?.();
    this.cancelWords = undefined;
  }

  reset(): void {
    this.superseded();
    this.done = false;
    this.playing = this.speaking = this.unanswered = this.starved = false;
    this.quietSince = -Infinity;
  }

  event(event: LiveEvent): void {
    // A provider that sends nothing in its pauses reports where an answer ends.
    if (event.type === 'outputEnded' || event.type === 'outputInterrupted') {
      this.done = true;
      this.starved = false;
      this.quietSince = -Infinity;
      return;
    }
    if (event.type === 'outputStarted') this.done = false;
    if (event.type !== 'transcript' || !event.text.trim()) return;
    this.unanswered = event.role === 'user';
    if (event.role === 'user') this.unheard.clear();
    else this.unheard.spoke(this.options.store.voice.now(), event.text);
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
    this.unheard.reported(this.options.store.voice.now());
    if (control.type === 'media_output') {
      if (control.playing) {
        this.askedAt = undefined;
        // The sound may start after the provider reported the end, so only a new answer unsets that.
        this.halted = false;
      } else if (this.playing && !this.done) this.quietSince = this.options.store.voice.now();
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
    this.starved = !this.done && bitrate === 0 && (this.starved || recent);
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
    const line = connectionNotice(profile, gapMs, this.unheard.start);
    const revision = this.revision;
    if (line && !this.options.ask(line, gapMs, () => revision === this.revision)) {
      this.refused = true;
      return;
    }
    this.lostAt = undefined;
    if (!line) return;
    this.askedAt = now;
    store.recordEvent(id, 'playback.continuation', { gapMs });
  }
}
