import { routeAudio } from './audio-output';
import { requestJitterTarget } from './rtc-target';
import { preferRed } from './rtc-codecs';
import { RtcRecovery } from './rtc-recovery';
import { RtcConnection } from './rtc-connection';
import { RtcVolume } from './rtc-volume';
import { RtcMetrics } from './rtc-metrics';
import { forwardedCall } from './rtc-forwarded';
import type { RtcProviderChannel } from './rtc-provider-channel';
import type { RtcFirstSound } from './rtc-first-sound';
import { candidateKinds } from './rtc-startup';
import { receiverAudio, RtcOutput } from './rtc-output';
import { SpeechConfirmation } from '../audio/speech-confirmation';
import type { RtcMeter } from './rtc-meter';
import { offlineSdpAnswer } from '@ovh/core/contracts';
import type {
  AudioControl,
  AudioWelcome,
  PlaybackProgress,
  RtcEventChannel,
  SpeechStopEvidence,
} from '@ovh/core/contracts';
import type { DeviceEvents, DeviceState } from '../client/ports';
import { browserScheduler } from './network';
import type { RtcContext, RtcEnvironment } from './rtc-context';
import { observe } from './rtc-stats';
import { receipt, output, withCounts, positionBase, finalReceipt } from './rtc-receipt';
export type { RtcEnvironment } from './rtc-context';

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

export class RtcMedia implements RtcContext {
  private duckingAllowed = true;
  private readonly recovery: RtcRecovery;
  private confirmation = new SpeechConfirmation();
  metrics: RtcMetrics | undefined;
  counts: RtcOutput | undefined;
  private nextSegment = 0;
  segment = 0;
  volume: RtcVolume | undefined;
  peer: RTCPeerConnection | undefined;
  audio: HTMLAudioElement | undefined;
  private routedSink = '';
  private cancel: (() => void) | undefined;
  private cancelIce: (() => void) | undefined;
  private connection: RtcConnection | undefined;
  private provider: RtcProviderChannel | undefined;
  firstSound: RtcFirstSound | undefined;
  meter: RtcMeter | undefined;
  lastSound = 0;
  playing = false;
  stopped = false;
  speaking = false;
  quietSince: number | undefined;
  resumeArmed = false;
  mutedSoundSince: number | undefined;
  private soundOff = false;
  /** The offline test adapter has no media peer: the call stays connected and silent. */
  private offline = false;
  silenceRms = 0.001;
  silenceMs = 600;
  diagnosticState: DeviceState | undefined;
  diagnosticAt = -Infinity;
  pairObserved = false;
  constructor(
    private welcome: AudioWelcome,
    readonly events: DeviceEvents,
    readonly environment: RtcEnvironment,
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
  send(control: AudioControl): void {
    this.events.control?.(control);
  }
  generations() {
    const { clientGen, providerGen, playbackEpoch } = this.welcome;
    return { clientGen, providerGen, playbackEpoch };
  }
  async offer(stream: MediaStream, events?: RtcEventChannel): Promise<string | undefined> {
    this.closePeer(true);
    const peer = this.environment.peer();
    this.peer = peer;
    this.metrics = new RtcMetrics(this.environment.now());
    this.counts = new RtcOutput(this.environment.now());
    this.segment = this.nextSegment++;
    this.confirmation = new SpeechConfirmation(
      this.welcome.player.stopConfirmation,
      this.welcome.player.rtcFalseStopMs,
    );
    const audio = this.environment.audio();
    this.audio = audio;
    this.routedSink = '';
    this.volume = new RtcVolume(audio, this.environment, this.welcome.player.ducking);
    this.volume.silence(this.soundOff);
    this.counts.silence(this.soundOff);
    if (!this.duckingAllowed) this.volume.allowDucking(false);
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    if (this.resumeOnTap) {
      audio.onpause = audio.onplaying = () => this.events.health?.();
    }
    // Browser echo cancellation uses the same processed microphone as local Silero.
    stream.getAudioTracks().forEach((track) => peer.addTrack(track, stream));
    preferRed(peer, this.environment.audioCodecs?.() ?? []);
    if (events) this.forwarded(peer, events);
    else peer.createDataChannel('oai-events');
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
    this.connection = new RtcConnection(peer, this.environment.scheduler, this.events, () => {
      if (this.peer === peer) this.failPeer();
    });
    const offer = await this.localOffer(peer);
    if (!offer || this.peer !== peer) return;
    return this.gatherOffer(peer, offer);
  }
  private forwarded(peer: RTCPeerConnection, events: RtcEventChannel) {
    const call = forwardedCall(peer, events, {
      scheduler: this.environment.scheduler,
      now: () => this.environment.now(),
      send: (control) => this.send(control),
      generations: () => this.generations(),
      mute: (muted) => this.volume?.interrupted(muted),
      failed: () => {
        if (this.peer === peer) this.failPeer();
      },
    });
    this.provider = call.provider;
    this.firstSound = call.firstSound;
  }
  /** A message of the server for the forwarded data channel, or only its sign of life. */
  command(data?: string): void {
    this.provider?.command(data);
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
    await this.firstSound?.release();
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
    this.offline = sdp === offlineSdpAnswer;
    if (this.offline) return;
    this.connection?.wait();
    await peer.setRemoteDescription({ type: 'answer', sdp });
    if (this.peer === peer) {
      this.events.startup?.('sdp_remote', { candidateKinds: candidateKinds(sdp) });
      this.metrics?.answer(sdp);
      this.schedule(peer);
    }
  }
  connected(): boolean {
    return this.offline || this.peer?.connectionState === 'connected';
  }
  private failPeer(): void {
    this.closePeer();
    this.send({ type: 'webrtc_failed', ...this.generations() });
  }
  private closeConnection(peer: RTCPeerConnection, replaced: boolean): void {
    const provider = this.provider;
    this.provider = undefined;
    const close = () => peer.close();
    if (!provider) close();
    else if (replaced) provider.replaced(close);
    else provider.hangUp(close);
  }
  schedule(peer: RTCPeerConnection): void {
    this.cancel?.();
    this.cancel = this.environment.scheduler.after(100, () => {
      void observe(this, peer);
    });
  }

  release(): void {
    this.recovery.reset();
    this.stopped = false;
    this.counts?.stop(false, this.environment.now());
    this.mutedSoundSince = undefined;
    this.quietSince = undefined;
    this.resumeArmed = false;
    this.volume?.resume();
    finalReceipt(this);
  }
  confirmUser(): void {
    if (this.confirmation.transcript(this.environment.now()) && this.playing)
      this.stop('transcript');
  }

  position(): PlaybackProgress {
    return withCounts(this, positionBase(this));
  }
  async freshPosition(): Promise<PlaybackProgress> {
    const progress = positionBase(this);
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
    return withCounts(this, progress, counts);
  }
  /** The sound key. Samples counted while the sound is off are no rendering evidence. */
  setSound(off: boolean): void {
    this.soundOff = off;
    this.volume?.silence(off);
    this.counts?.silence(off);
  }
  allowDucking(allowed: boolean): void {
    this.duckingAllowed = allowed;
    this.volume?.allowDucking(allowed);
  }
  suspect(speaking: boolean): void {
    this.volume?.suspect(speaking);
  }
  speech(speaking = true): void {
    const evidence = this.confirmation.speech(speaking, this.playing, this.environment.now());
    this.speaking = speaking;
    this.quietSince = undefined;
    this.resumeArmed = false;
    this.mutedSoundSince = undefined;
    this.recovery.speech(speaking);
    if (evidence) this.stop(evidence);
  }
  resetSpeech(): void {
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
    if (this.playing) output(this, false);
    else receipt(this);
  }
  closePeer(replaced = false): void {
    this.connection?.close();
    this.connection = undefined;
    this.resetSpeech();
    this.recovery.reset();
    const peer = this.peer;
    if (peer) finalReceipt(this);
    this.peer = undefined;
    this.firstSound?.close();
    this.firstSound = undefined;
    this.offline = false;
    this.cancelIce?.();
    this.cancel?.();
    this.cancel = undefined;
    if (peer) {
      peer.ontrack = peer.onconnectionstatechange = peer.oniceconnectionstatechange = null;
      peer.onicecandidate = peer.ondatachannel = null;
      this.closeConnection(peer, replaced);
    }
    this.volume?.close();
    this.volume = undefined;
    if (this.audio) {
      this.audio.onpause = this.audio.onplaying = null;
      this.audio.pause();
      this.audio.srcObject = null;
    }
    this.audio = undefined;
    output(this, false);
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
