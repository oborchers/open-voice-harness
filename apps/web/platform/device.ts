import type { AudioPacket, AudioWelcome, PlaybackProgress } from '@ovh/core/contracts';
import { SpeechSuspicion } from '../audio/speech-suspicion';
import { mobileEchoWarmupMs } from '../audio/speech-confirmation';
import { SileroDetector } from '../audio/detector';
import type { BargeInDetector, ProbabilityModel } from '../audio/detector';
import type { WorkletControl, WorkletEvent } from '../audio/bridge';
import type { DeviceEvents, DeviceState, VoiceDevice } from '../client/ports';
import { duckingDecision } from './ducking-devices';
import { Earcons } from './earcons';
import type { AudioAsset } from './earcons';
import { loadSilero } from './model';
import { RtcMedia, rtcEnvironment } from './rtc';
import { browserHearingPcm } from './hearing-capture';
import type { HearingOutput } from '../audio/hearing-capture';
import { rtcMeter } from './rtc-meter';
import type { RtcEnvironment } from './rtc';
import { captureMicrophone } from './microphones';
import { routeAudio } from './audio-output';

export interface DeviceEnvironment {
  context(): AudioContext;
  microphone(deviceId?: string): Promise<MediaStream>;
  node(context: AudioContext): AudioWorkletNode;
  model(): Promise<ProbabilityModel>;
  asset: AudioAsset;
  rtc?: RtcEnvironment;
  audioOutput?: string;
  devices?(): Promise<MediaDeviceInfo[]>;
  watchDevices?(changed: () => void): () => void;
}
export const deviceEnvironment: DeviceEnvironment = {
  context() {
    try {
      return new AudioContext({ sampleRate: 24000 });
    } catch {
      return new AudioContext();
    }
  },
  microphone: (deviceId) => captureMicrophone(navigator.mediaDevices, deviceId),
  devices: () => navigator.mediaDevices.enumerateDevices(),
  watchDevices(changed) {
    navigator.mediaDevices.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices.removeEventListener('devicechange', changed);
  },
  node: (context) =>
    new AudioWorkletNode(context, 'ovh-audio', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 1,
      channelCountMode: 'explicit',
    }),
  model: loadSilero,
  async asset(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Audio asset unavailable');
    return response.arrayBuffer();
  },
};
export class BrowserDevice implements VoiceDevice {
  private readonly context: AudioContext;
  private readonly resumed: Promise<void>;
  private readonly earcons: Earcons;
  private stream: MediaStream | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  private pendingStream: MediaStream | undefined;
  private player: AudioWorkletNode | undefined;
  private detector: BargeInDetector | undefined;
  private closed = false;
  private dialing = false;
  private rtc: RtcMedia | undefined;
  private setup: Promise<void> | undefined;
  private ducking: AudioWelcome['player']['ducking'];
  private duckingAllowed = true;
  private outputSink = '';
  private suspecting = false;
  private duckingActive = false;
  private duckProbability = 0;
  private unwatch: (() => void) | undefined;
  private captureGeneration = 0;
  private recovering: Promise<void> = Promise.resolve();
  private capturing = false;
  private muted = false;
  private soundOff = false;
  private reported = false;
  private generations = { clientGen: 0, providerGen: 0, playbackEpoch: 0 };
  private settleUntil = 0;
  private awaitingProvider = false;
  private contextState: AudioContextState;
  private language = 'en';
  private hearingWelcome: AudioWelcome | undefined;
  private positionReply: ((progress: PlaybackProgress | undefined) => void) | undefined;
  constructor(
    private readonly events: DeviceEvents,
    private readonly environment = deviceEnvironment,
    private readonly tapForCapture = false,
  ) {
    this.context = environment.context();
    this.contextState = this.context.state;
    this.resumed = this.context.resume();
    this.earcons = new Earcons(this.context, environment.asset);
    this.context.onstatechange = () => {
      const resumed = this.contextState !== 'running' && this.context.state === 'running';
      this.contextState = this.context.state;
      if (!this.closed) this.events.state(this.state());
      if (resumed) this.changeDevice('context_resumed');
    };
  }
  async prepare(): Promise<void> {
    if (this.tapForCapture) {
      // Both requests must start in the original tap, even if resume is pending.
      await Promise.all([this.resumed, this.openMicrophone()]);
    } else {
      await this.resumed;
      if (!this.closed) await this.openMicrophone();
    }
    if (this.closed) return;
    await Promise.all([
      this.context.audioWorklet.addModule('/worklet.js'),
      this.environment.audioOutput ? this.routeContext() : undefined,
    ]);
    if (this.closed) return;
    this.player = this.environment.node(this.context);
    this.player.port.onmessage = ({ data }: MessageEvent<WorkletEvent>) => this.message(data);
    this.player.connect(this.context.destination);
    this.capturing = true;
    this.attach(this.stream!);
    this.unwatch = this.environment.watchDevices?.(() => this.changeDevice('devicechange'));
    this.events.startup?.('device_prepared');
  }
  private async openMicrophone(): Promise<void> {
    const stream = await this.environment.microphone();
    if (this.closed) stream.getTracks().forEach((track) => track.stop());
    else this.stream = stream;
  }
  private attach(stream: MediaStream): void {
    this.source?.disconnect();
    this.source = this.context.createMediaStreamSource(stream);
    this.source.connect(this.player!);
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !this.muted && !this.awaitingProvider;
      track.onmute = track.onunmute = () => {
        if (this.stream === stream && !this.closed) this.events.state(this.state());
      };
      track.onended = () => {
        if (this.stream === stream && !this.closed) {
          this.events.state(this.state());
          this.changeDevice('track_ended');
        }
      };
    });
  }
  private changeDevice(reason: NonNullable<DeviceState['deviceChangeReason']>): void {
    if (!this.capturing || this.closed || this.tapForCapture) return;
    const generation = ++this.captureGeneration;
    this.recovering = this.recovering
      .then(async () => {
        if (generation !== this.captureGeneration) return;
        await this.replaceCapture(generation, reason);
      })
      .catch(() => {
        // A temporary missing device must not destroy the conversation. A later
        // devicechange or context resume retries capture without a provider restart.
        if (generation === this.captureGeneration)
          this.events.state({ ...this.state(), microphoneReason: 'device_change_failed' });
      });
  }
  private async replaceCapture(
    generation: number,
    reason: NonNullable<DeviceState['deviceChangeReason']>,
    request = this.environment.microphone(),
  ): Promise<void> {
    const next = await request;
    this.pendingStream = next;
    try {
      if (generation !== this.captureGeneration) return;
      if (!next.getAudioTracks().some((track) => track.readyState === 'live'))
        throw new Error('No live microphone');
      // Set before the sender swap, so that a muted call never leaks a moment of sound.
      this.updateCaptureTracks(next);
      await this.rtc?.replaceMicrophone(next);
      // A successful sender swap owns this track even when a newer request is
      // queued. Keep it alive until that request succeeds; only shutdown discards it.
      if (!this.capturing || this.closed) return;
      const previous = this.stream;
      this.stream = next;
      this.pendingStream = undefined;
      this.attach(next);
      previous?.getTracks().forEach((track) => track.stop());
      await Promise.all([this.routeContext(), this.rtc?.routeOutput()]);
      await this.updateDucking();
      if (generation !== this.captureGeneration) return;
      this.events.state({
        ...this.state(),
        deviceChangeReason: reason,
        previousDevice: previous ? 'audioinput' : 'none',
        nextDevice: 'audioinput',
      });
    } finally {
      if (this.pendingStream === next) {
        this.pendingStream = undefined;
        next.getTracks().forEach((track) => track.stop());
      }
    }
  }
  private lostCapture(): boolean {
    return (
      this.capturing &&
      !this.stream
        ?.getAudioTracks()
        .some(
          (track) => track.readyState === 'live' && (!track.muted || this.muted || this.settling()),
        )
    );
  }
  private settling(): boolean {
    return this.context.currentTime * 1000 < this.settleUntil;
  }
  audioDiagnostics(): string {
    return `audio.paused=${this.rtc?.pausedState() ?? 'unavailable'}, context.state=${this.context.state}`;
  }
  audioInterrupted(): boolean {
    return (
      this.context.state !== 'running' || this.lostCapture() || this.rtc?.playbackPaused() === true
    );
  }
  async resumeAudio(): Promise<void> {
    const work = [this.context.resume()];
    const playback = this.rtc?.resumePlayback();
    if (playback) work.push(playback);
    if (this.tapForCapture && this.lostCapture()) {
      const generation = ++this.captureGeneration;
      this.recovering = this.replaceCapture(generation, 'context_resumed');
      work.push(this.recovering);
      // A refused request can be retried and must not poison later WebRTC offers.
      this.recovering = this.recovering.catch(() => {});
    }
    await Promise.all(work);
  }
  private async routeContext(): Promise<void> {
    this.outputSink = await routeAudio(this.context, this.environment.audioOutput ?? '');
  }
  private post(control: WorkletControl): void {
    this.player?.port.postMessage(control);
  }
  async configure(welcome: AudioWelcome): Promise<void> {
    this.hearingWelcome = welcome.hearingCapture ? welcome : undefined;
    this.language = welcome.language ?? 'en';
    if (welcome.transport === 'webrtc') {
      this.rtc ??= new RtcMedia(
        { ...welcome },
        this.events,
        this.environment.rtc ?? {
          ...rtcEnvironment,
          meter: (stream) =>
            rtcMeter(
              this.context,
              stream,
              this.hearingWelcome ? (event) => this.hearingOutput(event) : undefined,
            ),
        },
        this.tapForCapture,
        this.environment.audioOutput,
      );
      this.rtc.configure(welcome);
    }
    this.post({
      type: 'configure',
      welcome,
      ...(this.tapForCapture
        ? { warmupUntil: this.context.currentTime * 1000 + mobileEchoWarmupMs }
        : {}),
    });
    const { clientGen, providerGen, playbackEpoch } = welcome;
    this.generations = { clientGen, providerGen, playbackEpoch };
    // A new player starts with sound on, and so does a new connection.
    if (this.soundOff && !this.rtc) this.post({ type: 'sound', off: true });
    this.reportSound();
    this.ducking = welcome.player.ducking;
    await Promise.all([this.updateDucking(), (this.setup ??= this.configureAudio(welcome))]);
    if (!this.closed) this.events.state(this.state());
  }
  private async configureAudio(welcome: AudioWelcome): Promise<void> {
    const detector = this.configureDetector(welcome.detector);
    const earcons = this.earcons.configure(welcome.earcons, welcome.earconAssets ?? {}).then(() => {
      if (!this.closed) {
        this.events.startup?.('earcons_ready');
        if (this.dialing) this.earcons.loop('dialing');
      }
    });
    await Promise.all([detector, earcons]);
  }
  private async configureDetector(config: AudioWelcome['detector']): Promise<void> {
    if (config.implementation === 'manual') return;
    if (config.implementation !== 'silero') throw new Error('Unknown barge-in detector');
    const model = await this.environment.model();
    if (this.closed) {
      await model.close();
      return;
    }
    const suspicion = new SpeechSuspicion((speaking, probability) => {
      this.suspecting = speaking;
      this.duckProbability = probability;
      this.applySuspicion();
    }, config);
    this.detector = new SileroDetector(model, config, {
      probability: (value) => suspicion.observe(value),
      speech: (event) => {
        // Record the cause before RTC emits clear, so reports can correlate the stop.
        this.events.speech(event);
        if (this.rtc) this.rtc.speech(event.speaking && event.mode === 'barge-in');
        else this.post({ type: 'speech', event });
      },
      error: () => this.events.error(),
      now: () => this.context.currentTime * 1000,
    });
    this.events.startup?.('detector_ready');
  }
  private async updateDucking(): Promise<void> {
    const stream = this.stream;
    const generation = this.captureGeneration;
    let devices: MediaDeviceInfo[] = [];
    try {
      devices = (await this.environment.devices?.()) ?? [];
    } catch {
      // Missing permission or output enumeration means unknown, preserving ducking.
    }
    if (this.closed || stream !== this.stream || generation !== this.captureGeneration) return;
    const decision = duckingDecision(
      this.ducking,
      stream?.getAudioTracks()[0]?.getSettings(),
      devices,
      this.rtc?.outputSink ?? this.outputSink,
    );
    this.duckingAllowed = decision.duckingAllowed;
    this.rtc?.allowDucking(this.duckingAllowed);
    this.post({ type: 'duck-policy', allowed: this.duckingAllowed });
    this.events.state({ ...this.state(), ...decision });
    this.applySuspicion();
  }
  private applySuspicion(): void {
    const speaking = this.suspecting && this.duckingAllowed;
    if (speaking === this.duckingActive) return;
    this.duckingActive = speaking;
    const time = this.context.currentTime * 1000;
    this.events.state({ time, ducking: speaking, duckProbability: this.duckProbability });
    if (this.rtc) this.rtc.suspect(speaking);
    else this.post({ type: 'duck', speaking, time });
  }
  private message(event: WorkletEvent): void {
    if (this.closed) return;
    if (event.type === 'position') {
      this.positionReply?.(event.progress);
      this.positionReply = undefined;
    } else if (event.type === 'hearing-output') this.hearingOutput(event);
    else if (event.type === 'vad') this.detector?.process(event.frame);
    else if (!this.rtc) this.events.audio(event);
  }
  private hearingOutput(event: HearingOutput): void {
    // Sound that nobody hears is no hearing evidence.
    if (!this.closed && this.hearingWelcome && !this.soundOff)
      this.events.control?.(
        browserHearingPcm(event, this.hearingWelcome, this.context.currentTime),
      );
  }
  async offer(): Promise<string | undefined> {
    await this.recovering;
    if (!this.stream || !this.rtc) return;
    this.rtcProviderReady(false);
    const offer = await this.rtc.offer(this.stream);
    await this.updateDucking();
    return offer;
  }
  answer(sdp: string): Promise<void> {
    return this.rtc?.answer(sdp) ?? Promise.resolve();
  }
  /** The sound key. The microphone, the audio context and the connection stay as they are. */
  setSound(off: boolean): void {
    this.soundOff = off;
    if (this.rtc) this.rtc.setSound(off);
    else this.post({ type: 'sound', off });
    this.reportSound();
  }
  /** The server decides what counts as heard or read, so it learns the key while it is off, and when it ends. */
  private reportSound(): void {
    if (this.soundOff || this.reported)
      this.events.control?.({ type: 'sound', ...this.generations, off: this.soundOff });
    this.reported = this.soundOff;
  }
  mute(muted: boolean): void {
    // After unmuting the system restores the track on its own time. Until then it is not lost.
    if (this.muted && !muted) this.settleUntil = this.context.currentTime * 1000 + 3000;
    this.muted = muted;
    this.refreshCaptureMute();
  }
  rtcProviderReady(ready: boolean): void {
    const awaitingProvider = !ready;
    if (!this.rtc || this.awaitingProvider === awaitingProvider) return;
    this.awaitingProvider = awaitingProvider;
    this.refreshCaptureMute();
  }
  private refreshCaptureMute(): void {
    // A replacement microphone may be on its way to the sender, so it is muted too.
    this.updateCaptureTracks(this.stream);
    this.updateCaptureTracks(this.pendingStream);
    this.events.state(this.state());
  }
  private updateCaptureTracks(stream?: MediaStream): void {
    stream
      ?.getAudioTracks()
      .forEach((track) => (track.enabled = !this.muted && !this.awaitingProvider));
  }
  confirmUser(): void {
    if (this.rtc) this.rtc.confirmUser();
    else this.post({ type: 'confirm-speech', time: this.context.currentTime * 1000 });
  }
  disconnect(): void {
    this.rtc?.closePeer();
    this.rtcProviderReady(true);
  }
  receive(packet: AudioPacket): void {
    if (this.rtc) return;
    this.events.state({
      time: this.context.currentTime * 1000,
      sourceSegment: packet.header.segment,
      sourcePosition: packet.header.position,
      sourceSamples: packet.header.samples,
    });
    this.post({ type: 'packet', packet, time: this.context.currentTime * 1000 });
  }
  position(): Promise<PlaybackProgress | undefined> {
    if (this.rtc) return Promise.resolve(this.rtc.position());
    if (!this.player || this.context.state !== 'running') return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.positionReply = resolve;
      this.post({ type: 'position' });
    });
  }
  finalPosition(): Promise<PlaybackProgress> | undefined {
    return this.rtc?.freshPosition();
  }
  say(text: string): Promise<void> {
    return new Promise((resolve) => {
      const speech = new SpeechSynthesisUtterance(text);
      speech.lang = this.language;
      speech.onend = () => resolve();
      speech.onerror = () => resolve();
      speechSynthesis.speak(speech);
    });
  }
  power(state: string): void {
    this.detector?.setMode(state === 'closed' || state === 'standby' ? 'wake' : 'barge-in');
    this.post({ type: 'power', state });
  }
  stop(): void {
    if (this.rtc) {
      this.rtc.stop();
      return;
    }
    this.post({
      type: 'stop',
      requestedFrame: Math.floor(this.context.currentTime * this.context.sampleRate),
    });
  }
  setDialing(active: boolean): void {
    this.dialing = active && !this.closed;
    if (this.dialing) this.earcons.loop('dialing');
    else this.earcons.stopLoop();
  }
  play(name: string, started?: () => void): Promise<void> {
    return this.earcons.play(name, started);
  }
  rtcConnected(): boolean {
    return this.rtc?.connected() ?? false;
  }
  private state(): DeviceState {
    const settings = this.stream?.getAudioTracks()[0]?.getSettings();
    const capture = {
      captureRate: settings?.sampleRate,
      channels: settings?.channelCount,
      echoCancellation: settings?.echoCancellation,
      noiseSuppression: settings?.noiseSuppression,
      autoGainControl: settings?.autoGainControl,
    };
    return {
      time: this.context.currentTime * 1000,
      audioState: this.context.state,
      microphoneState:
        !this.stream || this.stream.getAudioTracks().every((t) => t.readyState === 'ended')
          ? 'off'
          : this.context.state !== 'running' ||
              this.stream.getAudioTracks().some((t) => t.muted || t.enabled === false)
            ? 'paused'
            : 'on',
      microphoneReason:
        this.context.state !== 'running' ? `context_${this.context.state}` : 'track_state',
      sampleRate: this.context.sampleRate,
      baseLatencyMs: this.context.baseLatency * 1000,
      ...Object.fromEntries(Object.entries(capture).filter(([, value]) => value !== undefined)),
      ...(typeof this.context.outputLatency === 'number'
        ? { outputLatencyMs: this.context.outputLatency * 1000 }
        : {}),
    };
  }
  stopCapture(): number {
    this.capturing = false;
    this.captureGeneration++;
    this.unwatch?.();
    this.unwatch = undefined;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    this.pendingStream?.getTracks().forEach((track) => track.stop());
    this.pendingStream = undefined;
    return this.context.currentTime * 1000;
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.setDialing(false);
    this.disconnect();
    this.positionReply?.(undefined);
    this.positionReply = undefined;
    this.source?.disconnect();
    this.player?.disconnect();
    this.stopCapture();
    try {
      await this.detector?.close();
    } finally {
      if (this.context.state !== 'closed') await this.context.close();
    }
  }
}
