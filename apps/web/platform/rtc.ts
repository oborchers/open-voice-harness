import { routeAudio } from './audio-output';
import { requestJitterTarget } from './rtc-target';
import { preferRed } from './rtc-codecs';
import { RtcRecovery } from './rtc-recovery';
import { RtcVolume } from './rtc-volume';
import { RtcMetrics } from './rtc-metrics';
import { candidateKinds, selectedPair } from './rtc-startup';
import { receiverAudio, RtcOutput } from './rtc-output';
import { mobileEchoWarmupMs, SpeechConfirmation } from '../audio/speech-confirmation';
import type { RtcMeter } from './rtc-meter';
import type {
  AudioControl,
  AudioWelcome,
  PlaybackProgress,
  SpeechStopEvidence,
} from '@ovh/core/contracts';
import type { DeviceEvents, DeviceState } from '../client/ports';
import { browserScheduler } from './network';
import type { Scheduler } from '@ovh/core/contracts';

export interface RtcEnvironment {
  peer(): RTCPeerConnection;
  audioCodecs?(): RTCRtpCodec[];
  audio(): HTMLAudioElement;
  meter(stream: MediaStream): RtcMeter;
  stream(track: MediaStreamTrack): MediaStream;
  scheduler: Scheduler;
  now(): number;
  hidden?(): boolean;
}
export const rtcEnvironment: Omit<RtcEnvironment, 'meter'> = {
  peer: () => new RTCPeerConnection(),
  audioCodecs: () => RTCRtpReceiver.getCapabilities?.('audio')?.codecs ?? [],
  audio: () => document.createElement('audio'),
  stream: (track) => new MediaStream([track]),
  scheduler: browserScheduler,
  now: () => performance.now(),
  hidden: () => document.hidden,
};

/** Direct RTC media with receiver counters and no answer-specific source position. */
export class RtcMedia {
  private duckingAllowed = true;
  private readonly recovery: RtcRecovery;
  private confirmation = new SpeechConfirmation();
  private cancelSpeech: (() => void) | undefined;
  private metrics: RtcMetrics | undefined;
  private counts: RtcOutput | undefined;
  private nextSegment = 0;
  private segment = 0;
  private volume: RtcVolume | undefined;
  private peer: RTCPeerConnection | undefined;
  private audio: HTMLAudioElement | undefined;
  private routedSink = '';
  private cancel: (() => void) | undefined;
  private cancelIce: (() => void) | undefined;
  private cancelPeerConnect: (() => void) | undefined;
  private meter: RtcMeter | undefined;
  private lastSound = 0;
  private playing = false;
  private stopped = false;
  private speaking = false;
  private quietSince: number | undefined;
  private resumeArmed = false;
  private mutedSoundSince: number | undefined;
  private soundOff = false;
  private silenceRms = 0.001;
  private silenceMs = 600;
  private diagnosticState: DeviceState | undefined;
  private diagnosticAt = -Infinity;
  private pairObserved = false;
  constructor(
    private welcome: AudioWelcome,
    private readonly events: DeviceEvents,
    private readonly environment: RtcEnvironment,
    private readonly resumeOnTap = false,
    private readonly requestedSink = '',
  ) {
    this.recovery = new RtcRecovery(
      () => this.welcome.player,
      environment.scheduler,
      () => this.release(),
    );
    this.configure(welcome);
  }
  configure(welcome: AudioWelcome): void {
    if (
      welcome.providerGen !== this.welcome.providerGen ||
      welcome.clientGen !== this.welcome.clientGen
    ) {
      this.closePeer();
    } else if (welcome.playbackEpoch !== this.welcome.playbackEpoch) {
      this.resetSpeech();
    }
    this.welcome = { ...welcome };
    this.silenceRms = welcome.player.outputSilenceRms ?? 0.001;
    this.silenceMs = welcome.player.outputSilenceMs ?? 600;
  }
  private send(control: AudioControl): void {
    this.events.control?.(control);
  }
  private generations() {
    const { clientGen, providerGen, playbackEpoch } = this.welcome;
    return { clientGen, providerGen, playbackEpoch };
  }
  async offer(stream: MediaStream): Promise<string | undefined> {
    this.closePeer();
    const peer = this.environment.peer();
    this.peer = peer;
    this.metrics = new RtcMetrics(this.environment.now());
    this.counts = new RtcOutput(this.environment.now());
    this.segment = this.nextSegment++;
    this.confirmation = new SpeechConfirmation(
      this.welcome.player.stopConfirmation,
      this.welcome.player.rtcFalseStopMs,
      this.resumeOnTap ? this.environment.now() + mobileEchoWarmupMs : undefined,
    );
    const audio = this.environment.audio();
    this.audio = audio;
    this.routedSink = '';
    this.volume = new RtcVolume(audio, this.environment, this.welcome.player.ducking);
    this.volume.silence(this.soundOff);
    this.counts.silenced = this.soundOff;
    if (!this.duckingAllowed) this.volume.allowDucking(false);
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    if (this.resumeOnTap) {
      audio.onpause = audio.onplaying = () => this.events.health?.();
    }
    // Browser echo cancellation uses the same processed microphone as local Silero.
    stream.getAudioTracks().forEach((track) => peer.addTrack(track, stream));
    preferRed(peer, this.environment.audioCodecs?.() ?? []);
    peer.createDataChannel('oai-events');
    peer.onicecandidate = (event) => {
      if (this.peer === peer && event.candidate?.candidate)
        this.events.startup?.('ice_first_candidate');
    };
    peer.ontrack = (event) => {
      if (this.peer !== peer || event.track.kind !== 'audio') return;
      const requested = requestJitterTarget(
        event.receiver,
        this.welcome.player.rtcJitterBufferTargetMs,
      );
      this.metrics?.receiverTarget(requested);
      try {
        const remote = event.streams[0] ?? this.environment.stream(event.track);
        this.meter?.close();
        this.meter = this.environment.meter(remote);
        this.volume?.attach(this.meter);
        audio.srcObject = remote;
        void audio.play().catch((error: unknown) => {
          if (this.peer !== peer) return;
          if (this.resumeOnTap && error instanceof DOMException && error.name === 'NotAllowedError')
            this.events.health?.();
          else this.events.error();
        });
      } catch {
        this.events.error();
      }
    };
    peer.oniceconnectionstatechange = () => {
      if (this.peer === peer && ['connected', 'completed'].includes(peer.iceConnectionState)) {
        this.metrics?.connected(this.environment.now());
        this.events.startup?.('ice_connected');
      }
    };
    peer.onconnectionstatechange = () => {
      if (this.peer !== peer) return;
      if (peer.connectionState === 'connected') {
        this.clearPeerDeadline();
        this.events.startup?.('peer_connected');
        this.events.mediaReady?.();
      } else if (peer.connectionState === 'failed') this.failPeer();
    };
    const offer = await this.localOffer(peer);
    if (!offer || this.peer !== peer) return;
    return this.gatherOffer(peer, offer);
  }
  private async localOffer(
    peer: RTCPeerConnection,
  ): Promise<RTCSessionDescriptionInit | undefined> {
    if (this.requestedSink) await this.routeOutput();
    if (this.peer === peer) return peer.createOffer();
  }
  private async gatherOffer(peer: RTCPeerConnection, offer: RTCSessionDescriptionInit) {
    await peer.setLocalDescription(offer);
    if (this.peer !== peer) return;
    this.events.startup?.('sdp_local');
    if (!(await this.ice(peer)) || this.peer !== peer) return;
    const sdp = peer.localDescription?.sdp;
    if (!sdp || sdp.length > 48000) throw new Error('Invalid WebRTC offer');
    this.events.startup?.('ice_gathered', { candidateKinds: candidateKinds(sdp) });
    return sdp;
  }
  async replaceMicrophone(stream: MediaStream): Promise<void> {
    const peer = this.peer;
    if (!peer) return;
    const track = stream.getAudioTracks()[0];
    const sender = peer.getSenders().find((candidate) => candidate.track?.kind === 'audio');
    if (!track || !sender) throw new Error('Missing RTC microphone sender');
    await sender.replaceTrack(track);
    if (this.peer === peer) {
      this.speech(false);
      this.resetSpeech();
    }
  }
  playbackPaused(): boolean {
    return !!this.audio?.srcObject && this.audio.paused;
  }
  pausedState(): string {
    return this.audio ? String(this.audio.paused) : 'unavailable';
  }
  resumePlayback(): Promise<void> | undefined {
    if (this.playbackPaused()) return this.audio!.play();
  }
  get outputSink(): string | undefined {
    return this.audio ? this.routedSink : undefined;
  }
  async routeOutput(): Promise<void> {
    const audio = this.audio;
    if (!audio) return;
    const sink = await routeAudio(audio, this.requestedSink);
    if (this.audio === audio) this.routedSink = sink;
  }
  private ice(peer: RTCPeerConnection): Promise<boolean> {
    if (peer.iceGatheringState === 'complete') return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (ready: boolean) => {
        peer.onicegatheringstatechange = null;
        this.cancelIce = undefined;
        resolve(ready);
      };
      this.cancelIce = () => finish(false);
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') finish(this.peer === peer);
      };
    });
  }
  async answer(sdp: string): Promise<void> {
    const peer = this.peer;
    if (!peer) return;
    this.clearPeerDeadline();
    this.cancelPeerConnect = this.environment.scheduler.after(10_000, () => {
      if (this.peer !== peer || this.connected()) return;
      this.events.startup?.('peer_connect_timeout');
      this.failPeer();
    });
    await peer.setRemoteDescription({ type: 'answer', sdp });
    if (this.peer === peer) {
      this.events.startup?.('sdp_remote', { candidateKinds: candidateKinds(sdp) });
      this.metrics?.answer(sdp);
      this.schedule(peer);
    }
  }
  connected(): boolean {
    return this.peer?.connectionState === 'connected';
  }
  private clearPeerDeadline(): void {
    this.cancelPeerConnect?.();
    this.cancelPeerConnect = undefined;
  }
  private failPeer(): void {
    this.closePeer();
    this.send({ type: 'webrtc_failed', ...this.generations() });
  }
  private schedule(peer: RTCPeerConnection): void {
    this.cancel?.();
    this.cancel = this.environment.scheduler.after(100, () => {
      void this.observe(peer);
    });
  }
  private async observe(peer: RTCPeerConnection): Promise<void> {
    try {
      const stats = await peer.getStats();
      if (peer !== this.peer) return;
      if (!this.pairObserved) {
        const pair = selectedPair(stats);
        if (pair) {
          this.pairObserved = true;
          this.events.startup?.('ice_pair_selected', { selectedPair: pair });
        }
      }
      const metrics = this.metrics?.sample(stats, this.environment.now());
      if (metrics) {
        this.volume?.erle(metrics.erleDb);
        this.send({
          type: 'webrtc_stats',
          ...this.generations(),
          time: this.environment.now(),
          ...metrics,
        });
      }
      const row = receiverAudio(stats);
      if (row) this.sample(row, stats);
    } catch {
      if (peer === this.peer) this.events.error();
    } finally {
      if (peer === this.peer) this.schedule(peer);
    }
  }
  private sample(row: RTCInboundRtpStreamStats, stats: RTCStatsReport): void {
    const time = this.environment.now();
    if (!this.meter) return;
    this.sampleOutput(row, time);
    const sound = this.meter.rms() > this.silenceRms;
    if (sound) {
      this.lastSound = time;
      this.metrics?.sound(time);
    }
    const active = sound || (this.lastSound > 0 && time - this.lastSound < this.silenceMs);
    this.resume(sound, time);
    this.diagnosticState = {
      ...rtcDiagnostics(row, stats, time),
      rtcMutedOutputMs: this.mutedDuration(sound, time),
    };
    this.output(active && !this.stopped && this.audio?.paused === false, time);
    this.diagnostic(false, time);
  }
  private sampleOutput(row: RTCInboundRtpStreamStats, time: number): void {
    const counts = this.counts;
    if (!counts) return;
    const discarded = counts.discarded;
    counts.sample(row, time, this.audio?.paused !== false);
    if (counts.discarded !== discarded && (discarded === 0 || time - this.diagnosticAt >= 1000))
      this.receipt();
  }

  private mutedDuration(sound: boolean, time: number): number {
    if (sound && this.stopped && !this.speaking) this.mutedSoundSince ??= time;
    else this.mutedSoundSince = undefined;
    return this.mutedSoundSince === undefined ? 0 : time - this.mutedSoundSince;
  }

  /** A gap before speech end cannot release an interrupted stream. */
  private resume(sound: boolean, time: number): void {
    if (!this.stopped || this.speaking) return;
    if (!sound) {
      this.quietSince ??= time;
      if (time - this.quietSince >= this.silenceMs) this.resumeArmed = true;
    } else if (this.resumeArmed) {
      this.release();
    } else this.quietSince = undefined;
  }

  private release(): void {
    this.recovery.reset();
    this.stopped = false;
    this.counts?.stop(false, this.environment.now());
    this.mutedSoundSince = undefined;
    this.quietSince = undefined;
    this.resumeArmed = false;
    this.volume?.resume();
    this.finalReceipt();
  }
  confirmUser(): void {
    if (this.confirmation.transcript(this.environment.now()) && this.playing)
      this.stop('transcript');
  }

  private diagnostic(force: boolean, time: number): void {
    if (!this.diagnosticState || (!force && time - this.diagnosticAt < 1000)) return;
    this.diagnosticAt = time;
    this.events.state({ ...this.diagnosticState, time });
  }
  private receipt(progress = this.position()): void {
    this.send({ type: 'receipt', progress });
  }
  private output(playing: boolean, time = this.environment.now()): void {
    if (this.playing === playing) return;
    this.playing = playing;
    if (!playing) this.resetSpeech();
    this.send({ type: 'media_output', ...this.generations(), playing, time });
    this.diagnostic(true, time);
    if (!playing) this.receipt();
  }
  private withCounts(progress: PlaybackProgress, counts = this.counts): PlaybackProgress {
    return {
      ...progress,
      received: counts?.received ?? 0,
      rendered: counts?.rendered ?? 0,
      discarded: counts?.discarded ?? 0,
      concealed: counts?.concealed ?? 0,
      evidence: {
        ...progress.evidence!,
        ...(counts?.observed ? { rtcSamples: true } : {}),
      },
    };
  }
  position(): PlaybackProgress {
    return this.withCounts(this.positionBase());
  }
  private positionBase(): PlaybackProgress {
    return {
      ...this.generations(),
      segment: this.segment,
      received: 0,
      rendered: 0,
      discarded: 0,
      missing: 0,
      concealed: 0,
      state: 'running',
      status: 'uncertain',
      evidence: {
        attribution: 'unknown',
        endConfirmed: false,
        deviceKnown: false,
        uninterrupted: false,
      },
    };
  }
  async freshPosition(): Promise<PlaybackProgress> {
    const progress = this.positionBase();
    const counts = this.counts;
    const peer = this.peer;
    if (!peer || !counts) return progress;
    const paused = this.audio?.paused !== false;
    const sampledAt = this.environment.now();
    try {
      const row = receiverAudio(await peer.getStats());
      if (row) counts.sample(row, sampledAt, paused);
    } catch {
      // Some peer implementations stop supplying stats as soon as the peer closes.
    }
    return this.withCounts(progress, counts);
  }
  private finalReceipt(): void {
    void this.freshPosition().then((progress) => {
      if (progress.evidence?.rtcSamples) this.receipt(progress);
    });
  }
  /** The sound key. Samples counted while the sound is off are no rendering evidence. */
  setSound(off: boolean): void {
    this.soundOff = off;
    this.volume?.silence(off);
    if (this.counts) this.counts.silenced = off;
  }
  allowDucking(allowed: boolean): void {
    this.duckingAllowed = allowed;
    this.volume?.allowDucking(allowed);
  }
  suspect(speaking: boolean): void {
    this.volume?.suspect(speaking);
  }
  speech(speaking = true): void {
    this.confirmation.speech(speaking, this.playing, this.environment.now());
    this.speaking = speaking;
    this.quietSince = undefined;
    this.resumeArmed = false;
    this.mutedSoundSince = undefined;
    this.recovery.speech(speaking);
    this.cancelSpeech?.();
    this.cancelSpeech = undefined;
    if (speaking && this.playing) this.waitForLocalSpeech();
  }
  private waitForLocalSpeech(): void {
    const stop = () => {
      const evidence = this.confirmation.local(this.environment.now());
      if (evidence && this.playing) this.stop(evidence);
    };
    if (this.confirmation.delay === 0) stop();
    else this.cancelSpeech = this.environment.scheduler.after(this.confirmation.delay, stop);
  }
  private resetSpeech(): void {
    this.cancelSpeech?.();
    this.cancelSpeech = undefined;
    this.confirmation.reset();
  }
  stop(speechEvidence?: SpeechStopEvidence): void {
    if (!this.peer || !this.audio) return;
    this.resetSpeech();
    this.recovery.reset();
    if (speechEvidence) this.recovery.start(this.speaking);
    this.volume?.stop();
    this.stopped = true;
    this.counts?.stop(true, this.environment.now());
    this.quietSince = undefined;
    this.resumeArmed = false;
    this.mutedSoundSince = undefined;
    this.lastSound = this.environment.now();
    this.welcome.playbackEpoch++;
    this.send({
      type: 'clear',
      ...this.generations(),
      rendered: this.counts?.rendered ?? 0,
      discarded: this.counts?.discarded ?? 0,
      reason: speechEvidence ? 'speech' : 'manual',
      ...(speechEvidence ? { speechEvidence } : {}),
    });
    if (this.playing) this.output(false);
    else this.receipt();
  }
  closePeer(): void {
    this.clearPeerDeadline();
    this.resetSpeech();
    this.recovery.reset();
    const peer = this.peer;
    if (peer) this.finalReceipt();
    this.peer = undefined;
    this.cancelIce?.();
    this.cancel?.();
    this.cancel = undefined;
    if (peer) {
      peer.ontrack = peer.onconnectionstatechange = peer.oniceconnectionstatechange = null;
      peer.onicecandidate = null;
      peer.close();
    }
    this.volume?.close();
    this.volume = undefined;
    if (this.audio) {
      this.audio.onpause = this.audio.onplaying = null;
      this.audio.pause();
      this.audio.srcObject = null;
    }
    this.audio = undefined;
    this.output(false);
    this.metrics = undefined;
    this.pairObserved = false;
    this.counts = undefined;
    this.meter?.close();
    this.meter = undefined;
    this.lastSound = 0;
    this.stopped = this.speaking = this.resumeArmed = false;
    this.quietSince = this.mutedSoundSince = undefined;
    this.diagnosticState = undefined;
    this.diagnosticAt = -Infinity;
  }
}

function rtcDiagnostics(row: RTCInboundRtpStreamStats, stats: RTCStatsReport, time: number) {
  const codec = stats.get(row.codecId ?? '') as { mimeType?: string } | undefined;
  return {
    time,
    ...(codec?.mimeType ? { rtcCodec: codec.mimeType } : {}),
    ...(row.jitter !== undefined ? { rtcJitterMs: row.jitter * 1000 } : {}),
    ...(row.concealedSamples !== undefined ? { rtcConcealedSamples: row.concealedSamples } : {}),
    ...(row.concealmentEvents !== undefined ? { rtcConcealmentEvents: row.concealmentEvents } : {}),
    ...(row.packetsLost !== undefined ? { rtcPacketsLost: Math.max(0, row.packetsLost) } : {}),
  };
}
