import type {
  AudioPacket,
  PlaybackProgress,
  PlayerConfig,
  SpeechStopEvidence,
} from '@ovh/core/contracts';
import { SampleRing } from './buffer';
import { Resampler } from './resampler';
import { PlaybackLedger } from './ledger';
import { Ducking } from './ducking';
import { OutputActivity } from './output-activity';
import { SpeechConfirmation } from './speech-confirmation';

export interface PlayerMetrics {
  received: number;
  rendered: number;
  discarded: number;
  missing: number;
  concealed: number;
  underruns: number;
  rebufferings: number;
}
export interface LocalStop {
  sampleRate: number;
  epoch: number;
  requestedFrame: number;
  flushFrame: number;
  progress: PlaybackProgress;
  speechEvidence?: SpeechStopEvidence;
}
export class Player {
  private readonly ring: SampleRing;
  private readonly ducking: Ducking;
  private readonly ledger = new PlaybackLedger();
  private readonly confirmation: SpeechConfirmation;
  private resampler: Resampler;
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly backlogMs: number;
  private readonly startupMs: number;
  private readonly trimBacklogSilence: boolean;
  private readonly output: OutputActivity;
  private deviceQuietTrimmed = 0;
  /** The person turned the sound off. Playback runs on, but nothing reaches them. */
  private silenced = false;
  /** Samples were consumed while silenced since the last interruption, so the answer is not proven heard. */
  private silencedConsumed = false;
  get playing(): boolean {
    return this.output.playing;
  }
  targetMs: number;
  readonly metrics: PlayerMetrics = {
    received: 0,
    rendered: 0,
    discarded: 0,
    missing: 0,
    concealed: 0,
    underruns: 0,
    rebufferings: 0,
  };
  renderDelayMs = 0;
  private nextRenderFrame: number | undefined;
  private relayClockOffset = Infinity;
  private buffering = true;
  private firstQueuedAt = -1;
  private cleanSince = 0;
  private audibleAt = -Infinity;
  private lastRenderMs = -Infinity;
  private speaking = false;
  private suppression = false;
  private quietSamples = 0;
  private pendingStop: { requestedFrame: number; speechEvidence?: SpeechStopEvidence } | undefined;
  private deviceRendered = 0;
  private expectedPosition: number | undefined;
  private clientGen = 0;
  private providerGen = 0;
  private lastOutput = 0;
  private fadeLeft = 0;
  private fading = false;
  epoch = 0;
  get queuedSamples(): number {
    return this.ring.size;
  }
  constructor(
    readonly rate: number,
    config: PlayerConfig = {},
    warmupUntil?: number,
  ) {
    this.ducking = new Ducking(config.ducking);
    this.confirmation = new SpeechConfirmation(config.stopConfirmation, undefined, warmupUntil);
    this.minMs = config.minMs ?? 60;
    this.maxMs = config.maxMs ?? 240;
    this.targetMs = config.startupMs ?? 120;
    this.startupMs = this.targetMs;
    this.backlogMs = config.backlogMs ?? 500;
    this.trimBacklogSilence = config.trimBacklogSilence ?? true;
    this.output = new OutputActivity(rate, config);
    if (this.minMs > this.targetMs || this.targetMs > this.maxMs)
      throw new Error('Invalid player targets');
    this.ring = new SampleRing(Math.ceil(rate * 2), true);
    this.resampler = new Resampler(24000, rate);
  }
  configure(clientGen: number, providerGen: number, epoch: number): void {
    this.clientGen = clientGen;
    this.providerGen = providerGen;
    this.epoch = epoch;
    this.ring.clear();
    this.resampler.reset();
    this.ledger.clear(true);
    this.buffering = true;
    this.firstQueuedAt = -1;
    this.nextRenderFrame = undefined;
    this.renderDelayMs = 0;
    this.relayClockOffset = Infinity;
    this.expectedPosition = undefined;
    this.suppression = false;
    this.speaking = false;
    this.pendingStop = undefined;
    this.confirmation.reset();
    this.audibleAt = -Infinity;
    this.lastRenderMs = -Infinity;
    this.deviceRendered = 0;
    this.deviceQuietTrimmed = 0;
    this.silencedConsumed = false;
    this.output.reset();
    this.ducking.reset();
    this.lastOutput = 0;
    this.fadeLeft = 0;
    this.fading = false;
    Object.keys(this.metrics).forEach((key) => {
      this.metrics[key as keyof PlayerMetrics] = 0;
    });
  }
  receive(packet: AudioPacket, now: number): boolean {
    const h = packet.header;
    if (
      h.clientGen !== this.clientGen ||
      h.providerGen !== this.providerGen ||
      h.playbackEpoch !== this.epoch
    )
      return false;
    if (this.expectedPosition !== undefined && h.position < this.expectedPosition) return false;
    this.metrics.received += packet.samples.length;
    if (this.expectedPosition !== undefined)
      this.metrics.missing += Math.max(0, h.position - this.expectedPosition);
    this.expectedPosition = h.position + packet.samples.length;
    if (this.suppression && !this.release(packet.samples)) {
      this.metrics.discarded += packet.samples.length;
      return false;
    }
    const pcm = Float32Array.from(packet.samples, (sample) => sample / 32768);
    this.ledger.received(h);
    const samples = this.resampler.convert(pcm);
    this.ring.push(samples);
    this.ledger.queued(this.resampler.sourceStart, samples.length, 24000 / this.rate);
    if (this.firstQueuedAt < 0 && this.ring.size) this.firstQueuedAt = now;
    const expectedAt = this.expectedArrival(now, h.relayReceivedAtMs);
    if (this.buffering && this.ring.size) this.scheduleStart(expectedAt);
    return true;
  }
  private expectedArrival(now: number, relayTime: number | undefined): number {
    if (relayTime === undefined) return now;
    // The fastest observed delivery establishes the offset between clocks.
    this.relayClockOffset = Math.min(this.relayClockOffset, now - relayTime);
    return relayTime + this.relayClockOffset;
  }
  private scheduleStart(expectedAt: number): void {
    const readyAt =
      this.ring.size >= (this.rate * this.targetMs) / 1000
        ? expectedAt
        : expectedAt + this.startupMs;
    const frame = Math.ceil((readyAt * this.rate) / 1000);
    this.nextRenderFrame = Math.min(this.nextRenderFrame ?? frame, frame);
  }
  private release(samples: Int16Array): boolean {
    const rms = Math.sqrt(
      samples.reduce((sum, sample) => sum + (sample / 32768) ** 2, 0) / samples.length,
    );
    this.quietSamples = !this.speaking && rms <= 0.005 ? this.quietSamples + samples.length : 0;
    if (this.quietSamples < 4800) return false;
    this.suppression = false;
    return true;
  }
  allowDucking(allowed: boolean): void {
    this.ducking.allow(allowed);
  }
  /** Keep the output running with zeros, so position and activity stay as they are. */
  setSound(off: boolean): void {
    this.silenced = off;
  }
  suspect(speaking: boolean, now: number): void {
    this.ducking.speech(speaking, now);
  }
  speech(speaking: boolean, now: number, mode: 'barge-in' | 'wake' = 'barge-in'): void {
    this.speaking = speaking;
    if (speaking) this.quietSamples = 0;
    if (mode === 'wake') this.confirmation.reset();
    else {
      this.confirmation.speech(speaking, this.recentlyAudible(), now);
      this.stopForSpeech(now, this.confirmation.local(now));
    }
  }
  private recentlyAudible(): boolean {
    return this.lastRenderMs - this.audibleAt <= 150;
  }
  confirmSpeech(now: number): void {
    if (this.confirmation.transcript(now)) this.stopForSpeech(now, 'transcript');
  }
  private stopForSpeech(now: number, evidence: SpeechStopEvidence | undefined): void {
    if (evidence && this.recentlyAudible() && this.pendingStop === undefined)
      this.stop(Math.floor((now * this.rate) / 1000), evidence);
  }
  stop(requestedFrame: number, speechEvidence?: SpeechStopEvidence): void {
    this.confirmation.reset();
    this.pendingStop = { requestedFrame, ...(speechEvidence ? { speechEvidence } : {}) };
  }
  private flush(frame: number): LocalStop | undefined {
    this.stopForSpeech(this.lastRenderMs, this.confirmation.local(this.lastRenderMs));
    if (this.pendingStop === undefined) return undefined;
    const request = this.pendingStop;
    this.pendingStop = undefined;
    this.metrics.discarded = this.metrics.received - this.metrics.rendered;
    this.ring.clear();
    this.resampler.reset();
    this.ledger.clear();
    this.buffering = true;
    this.firstQueuedAt = -1;
    this.nextRenderFrame = undefined;
    this.renderDelayMs = 0;
    this.relayClockOffset = Infinity;
    this.suppression = true;
    this.quietSamples = 0;
    this.audibleAt = -Infinity;
    this.epoch++;
    this.silencedConsumed = false;
    this.fadeLeft = Math.ceil(this.rate * 0.005);
    this.fading = true;
    this.output.reset();
    return {
      sampleRate: this.rate,
      epoch: this.epoch,
      ...request,
      flushFrame: frame,
      progress: this.progress('interrupted'),
    };
  }
  private hearingConsumed = false;
  render(channels: Float32Array[], frame: number): LocalStop | undefined {
    this.hearingConsumed = false;
    this.lastRenderMs = (frame / this.rate) * 1000;
    const stop = this.flush(frame);
    const output = channels[0];
    if (!output) {
      this.measureRenderDelay(frame, 0);
      return stop;
    }
    const now = (frame / this.rate) * 1000;
    this.recoverBacklog(frame);
    if (
      this.buffering &&
      this.ring.size &&
      (this.ring.size >= (this.rate * this.targetMs) / 1000 ||
        now - this.firstQueuedAt >= this.startupMs)
    ) {
      this.buffering = false;
      this.cleanSince = now;
    }
    if (!this.buffering && this.ring.size < output.length) {
      const tail = this.resampler.drain();
      this.ring.push(tail);
      this.ledger.queued(this.resampler.sourceStart, tail.length, 24000 / this.rate);
    }
    let consumed = 0;
    for (let i = 0; i < output.length; i++) {
      const sample = this.buffering ? undefined : this.ring.take();
      output[i] = sample === undefined ? this.conceal() : sample;
      if (sample !== undefined) {
        this.lastOutput = sample;
        this.fading = false;
        consumed++;
        if (Math.abs(sample) > 0.005) this.audibleAt = (frame / this.rate) * 1000;
      }
    }
    this.hearingConsumed = consumed > 0;
    this.measureRenderDelay(frame, consumed);
    this.record(consumed, output.length, now);
    // Activity measures source output, before local attenuation.
    if (!this.suppression) this.output.render(output);
    this.attenuate(output, frame);
    channels.slice(1).forEach((channel) => channel.set(output));
    return stop;
  }
  /** Local ducking, or nothing at all while the sound is off. */
  private attenuate(output: Float32Array, frame: number): void {
    for (let i = 0; i < output.length; i++)
      output[i] = this.silenced
        ? 0
        : output[i]! * this.ducking.gain(((frame + i) / this.rate) * 1000);
  }
  hearingProgress(): PlaybackProgress {
    const progress = this.progress();
    // The cursor persists through quiet gaps. The current quantum owns no source in that case.
    if (!this.hearingConsumed) delete progress.samplePosition;
    return progress;
  }
  private measureRenderDelay(frame: number, consumed: number): void {
    const due = this.nextRenderFrame;
    this.renderDelayMs = (this.lateFrames(frame) * 1000) / this.rate;
    if (!this.ring.size) this.nextRenderFrame = undefined;
    else if (due !== undefined) this.nextRenderFrame = due + consumed;
  }
  private lateFrames(frame: number): number {
    return Math.max(0, frame - (this.nextRenderFrame ?? frame));
  }
  private recoverBacklog(frame: number): void {
    if (!this.trimBacklogSilence) return;
    const late = this.lateFrames(frame);
    if (late <= (this.rate * this.backlogMs) / 1000) return;
    const reserve = Math.ceil((this.rate * this.targetMs) / 1000);
    const excess = Math.max(0, this.ring.size - reserve);
    const skipped = this.ring.trimSilence(Math.min(late, excess), Math.round(this.rate / 100));
    this.ledger.consume(skipped, false);
    const before = this.quietTrimmed();
    this.deviceQuietTrimmed += skipped;
    if (this.nextRenderFrame !== undefined) this.nextRenderFrame += skipped;
    this.metrics.discarded += this.quietTrimmed() - before;
  }
  private quietTrimmed(): number {
    return Math.floor((this.deviceQuietTrimmed * 24000) / this.rate);
  }
  private conceal(): number {
    const length = Math.ceil(this.rate * 0.005);
    if (!this.fading) {
      this.fading = true;
      this.fadeLeft = length;
    }
    return (this.lastOutput * Math.max(0, --this.fadeLeft)) / length;
  }
  private record(consumed: number, total: number, now: number): void {
    // Silenced samples were consumed but never played: they are no rendering evidence.
    if (this.silenced && consumed > 0) this.silencedConsumed = true;
    if (!this.silenced) this.deviceRendered += consumed;
    this.ledger.consume(consumed, !this.silenced);
    this.metrics.rendered = Math.min(
      this.metrics.received - this.metrics.discarded,
      Math.floor((this.deviceRendered * 24000) / this.rate),
    );
    this.metrics.concealed += total - consumed;
    if (!this.buffering && consumed < total) {
      this.metrics.underruns++;
      this.metrics.rebufferings++;
      this.targetMs = Math.min(this.maxMs, this.targetMs + 40);
      this.buffering = true;
      this.firstQueuedAt = -1;
    } else if (!this.buffering && now - this.cleanSince >= 10000) {
      this.targetMs = Math.max(this.minMs, this.targetMs - 10);
      this.cleanSince = now;
    }
  }
  progress(state: PlaybackProgress['state'] = 'running'): PlaybackProgress {
    return {
      clientGen: this.clientGen,
      providerGen: this.providerGen,
      playbackEpoch: this.epoch,
      segment: this.ledger.played?.segment ?? 0,
      ...(this.ledger.played ? { samplePosition: this.ledger.played.samplePosition } : {}),
      positionConfidence: this.rate === 24000 ? 'exact' : 'estimated',
      received: this.metrics.received,
      rendered: this.metrics.rendered,
      discarded: this.metrics.discarded,
      quietTrimmed: this.quietTrimmed(),
      missing: this.metrics.missing,
      concealed: this.metrics.concealed,
      state,
      status: this.suppression ? 'interrupted' : 'uncertain',
      renderSampleRate: this.rate,
      evidence: {
        attribution: 'unknown',
        endConfirmed: false,
        deviceKnown: state === 'running',
        uninterrupted:
          !this.silencedConsumed &&
          this.metrics.discarded === 0 &&
          this.metrics.missing === 0 &&
          this.metrics.underruns === 0,
      },
    };
  }
}
