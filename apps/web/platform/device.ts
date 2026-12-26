import type {
  AudioPacket,
  AudioWelcome,
  PlaybackProgress,
  RtcEventChannel,
} from '@ovh/core/contracts';
import type { BargeInDetector } from '../audio/detector';
import type { WorkletControl, WorkletEvent } from '../audio/bridge';
import type { AudioPaths, DeviceEvents, DeviceState, VoiceDevice } from '../client/ports';
import { deviceState, observeContext } from './device-state';
import { Earcons } from './earcons';
import { assetURL } from './assets';
import { RtcMedia, rtcEnvironment } from './rtc';
import { DeviceLog } from './device-log';
import { browserHearingPcm } from './hearing-capture';
import type { HearingOutput } from '../audio/hearing-capture';
import { rtcMeter } from './rtc-meter';
import { rtcSilence } from './rtc-silence';
import { routeAudio } from './audio-output';
import { VoiceElement } from './voice-element';
import { deviceEnvironment } from './device-environment';
import {
  openMicrophone,
  attach,
  changeDevice,
  replaceCapture,
  lostCapture,
  captureState,
} from './device-capture';
import { configureDetector, updateDucking } from './device-detector';

export { deviceEnvironment } from './device-environment';
export type { DeviceEnvironment } from './device-environment';

export class BrowserDevice implements VoiceDevice {
  readonly context: AudioContext;
  private readonly resumed: Promise<void>;
  private readonly earcons: Earcons;
  private readonly reportContext: () => void;
  stream: MediaStream | undefined;
  source: MediaStreamAudioSourceNode | undefined;
  pendingStream: MediaStream | undefined;
  player: AudioWorkletNode | undefined;
  private voice: VoiceElement | undefined;
  detector: BargeInDetector | undefined;
  closed = false;
  readonly log: DeviceLog;
  private dialing = false;
  rtc: RtcMedia | undefined;
  private setup: Promise<void> | undefined;
  ducking: AudioWelcome['player']['ducking'];
  duckingAllowed = true;
  outputSink = '';
  suspecting = false;
  duckingActive = false;
  duckProbability = 0;
  private unwatch: (() => void) | undefined;
  captureGeneration = 0;
  recovering: Promise<void> = Promise.resolve();
  capturing = false;
  muted = false;
  private soundOff = false;
  private silenceWorking: (() => void) | undefined;
  private reported = false;
  private generations = { clientGen: 0, providerGen: 0, playbackEpoch: 0 };
  private recapturing: Promise<void> | undefined;
  awaitingProvider = false;
  private contextState: AudioContextState;
  private language = 'en';
  private hearingWelcome: AudioWelcome | undefined;
  private positionReply: ((progress: PlaybackProgress | undefined) => void) | undefined;
  constructor(
    readonly events: DeviceEvents,
    readonly environment = deviceEnvironment,
    readonly tapForCapture = false,
  ) {
    this.context = environment.context();
    this.log = new DeviceLog(
      () => environment.rtc?.now() ?? performance.now(),
      (state) => events.state(state),
    );
    this.contextState = this.context.state;
    this.resumed = this.context.resume();
    this.earcons = new Earcons(this.context, environment.asset, environment.scheduler, (event) =>
      events.browserDiagnostic?.(event),
    );
    this.context.onstatechange = () => {
      const resumed = this.contextState !== 'running' && this.context.state === 'running';
      this.contextState = this.context.state;
      if (!this.closed) this.events.state(this.state());
      if (resumed) changeDevice(this, 'context_resumed');
      // The interruption held the voice back. It is over, so the next words are heard at once.
      if (resumed && this.capturing && this.rtc?.stopped) this.rtc.release('audio_context_resumed');
    };
    this.reportContext = observeContext(this.context, events);
  }
  async prepare(): Promise<void> {
    if (this.tapForCapture) {
      // Both requests must start in the original tap, even if resume is pending.
      await Promise.all([this.resumed, openMicrophone(this)]);
    } else {
      await this.resumed;
      if (!this.closed) await openMicrophone(this);
    }
    if (this.closed) return;
    await Promise.all([
      this.context.audioWorklet.addModule(assetURL('/worklet.js')),
      this.environment.audioOutput ? this.routeContext() : undefined,
    ]);
    if (this.closed) return;
    this.player = this.environment.node(this.context);
    this.player.port.onmessage = ({ data }: MessageEvent<WorkletEvent>) => this.message(data);
    this.player.connect(this.context.destination);
    this.capturing = true;
    attach(this, this.stream!);
    this.unwatch = this.environment.watchDevices?.(() => changeDevice(this, 'devicechange'));
    this.events.startup?.('device_prepared');
  }
  audioDiagnostics(): string {
    return `audio.paused=${this.rtc?.pausedState() ?? 'unavailable'}, context.state=${this.context.state}`;
  }
  audioPaths(): AudioPaths {
    return {
      capture: this.muted ? 'running' : captureState(this),
      playback:
        this.context.state === 'running' &&
        this.rtc?.playbackPaused() !== true &&
        this.voice?.paused !== true,
      held: (this.context.state as string) === 'interrupted',
      connection: this.rtc?.segment ?? 0,
    };
  }
  /** Capture first: a phone plays without a tap only while the page captures. */
  async restartAudio(newCapture: boolean): Promise<void> {
    try {
      if (newCapture)
        await (this.recapturing ??= this.recapture('track_ended').finally(() => {
          this.recapturing = undefined;
        }));
    } finally {
      // While playback may not begin, this stays open, so nothing waits for it.
      void this.context.resume().catch(() => {});
      await this.playAgain();
    }
  }
  async resumeAudio(): Promise<void> {
    const work = [this.context.resume()];
    const playback = this.playAgain();
    if (playback) work.push(playback);
    if (this.tapForCapture && lostCapture(this)) work.push(this.recapture('context_resumed'));
    await Promise.all(work);
  }
  private playAgain(): Promise<void> | undefined {
    return this.rtc?.resumePlayback() ?? this.voice?.resume();
  }
  private recapture(reason: 'context_resumed' | 'track_ended'): Promise<void> {
    const request = replaceCapture(this, ++this.captureGeneration, reason);
    // A refused request can be retried and must not poison later WebRTC offers.
    this.recovering = request.catch(() => {});
    return request;
  }
  async routeContext(): Promise<void> {
    this.outputSink = await routeAudio(this.context, this.environment.audioOutput ?? '');
  }
  post(control: WorkletControl): void {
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
          silence: () => rtcSilence(this.context, this.environment.element()),
          meter: (stream) =>
            rtcMeter(
              this.context,
              stream,
              this.hearingWelcome ? (event) => this.hearingOutput(event) : undefined,
            ),
        },
        {
          resumeOnTap: this.tapForCapture,
          sink: this.environment.audioOutput,
          log: this.log.media,
        },
      );
      this.rtc.configure(welcome);
    } else if (this.tapForCapture && this.player && !this.voice) {
      this.voice = new VoiceElement(this.context, this.player, this.environment.element(), () => {
        this.silencePlayer();
        this.events.health?.();
      });
      this.post({ type: 'learn-echo' });
    }
    this.post({ type: 'configure', welcome });
    const { clientGen, providerGen, playbackEpoch } = welcome;
    this.generations = { clientGen, providerGen, playbackEpoch };
    // A new player starts with sound on, and so does a new connection.
    if (!this.rtc && (this.soundOff || this.voice?.paused)) this.silencePlayer();
    this.reportSound();
    this.ducking = welcome.player.ducking;
    await Promise.all([updateDucking(this), (this.setup ??= this.configureAudio(welcome))]);
    if (!this.closed) this.events.state(this.state());
  }
  private async configureAudio(welcome: AudioWelcome): Promise<void> {
    const detector = configureDetector(this, welcome.detector);
    const earcons = this.earcons.configure(welcome.earcons, welcome.earconAssets ?? {}).then(() => {
      if (!this.closed) {
        this.events.startup?.('earcons_ready');
        if (this.dialing) this.dial();
      }
    });
    await Promise.all([detector, earcons]);
  }
  private message(event: WorkletEvent): void {
    if (this.closed) return;
    if (event.type === 'position') {
      this.positionReply?.(event.progress);
      this.positionReply = undefined;
    } else if (event.type === 'ducked') this.log.relay.duck(event.ducked);
    else if (event.type === 'hearing-output') this.hearingOutput(event);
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
  async offer(events?: RtcEventChannel): Promise<string | undefined> {
    await this.recovering;
    if (!this.stream || !this.rtc) return;
    this.rtcProviderReady(false);
    const offer = await this.rtc.offer(this.stream, events);
    await updateDucking(this);
    return offer;
  }
  command(data?: string): void {
    this.rtc?.command(data);
  }
  answer(sdp: string): Promise<void> {
    return this.rtc?.answer(sdp) ?? Promise.resolve();
  }
  /** The sound key. The microphone, the audio context and the connection stay as they are. */
  setSound(off: boolean): void {
    this.soundOff = off;
    if (off) this.silenceWorking?.();
    if (this.rtc) this.rtc.setSound(off);
    else this.silencePlayer();
    this.reportSound();
  }
  /** Nobody hears a paused element, so its samples count as little as with the sound off. */
  private silencePlayer(): void {
    const paused = this.voice?.paused === true;
    this.post({ type: 'sound', off: this.soundOff || paused });
    this.log.relay.silence(this.soundOff, paused);
  }
  /** The server decides what counts as heard or read, so it learns the key while it is off, and when it ends. */
  private reportSound(): void {
    if (this.soundOff || this.reported)
      this.events.control?.({ type: 'sound', ...this.generations, off: this.soundOff });
    this.reported = this.soundOff;
  }
  mute(muted: boolean): void {
    this.muted = muted;
    this.refreshCaptureMute(muted ? 'user_mute' : 'user_unmute');
  }
  rtcProviderReady(ready: boolean, reason = ready ? 'provider_ready' : 'awaiting_provider'): void {
    const awaitingProvider = !ready;
    if (!this.rtc || this.awaitingProvider === awaitingProvider) return;
    this.awaitingProvider = awaitingProvider;
    this.refreshCaptureMute(reason);
  }
  private refreshCaptureMute(reason: string): void {
    // A replacement microphone may be on its way to the sender, so it is muted too.
    this.updateCaptureTracks(this.stream);
    this.updateCaptureTracks(this.pendingStream);
    this.log.microphone.enabled(!this.muted && !this.awaitingProvider, reason);
    this.events.state(this.state());
  }
  updateCaptureTracks(stream?: MediaStream): void {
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
    this.rtcProviderReady(true, 'connection_closed');
  }
  reportReception(): void {
    this.rtc?.reception?.flush();
  }
  /** The provider's output start, as the page received it. */
  announced(): void {
    this.rtc?.announced();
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
    // Closed, the WebSocket worklet stops sending the microphone until the call wakes.
    const sending = !this.muted && !this.awaitingProvider;
    this.log.microphone.power(!this.rtc && state === 'closed', sending);
  }
  stop(reason?: 'device'): void {
    if (this.rtc) {
      this.rtc.stop(undefined, reason);
      return;
    }
    this.post({
      type: 'stop',
      requestedFrame: Math.floor(this.context.currentTime * this.context.sampleRate),
    });
  }
  setDialing(active: boolean): void {
    this.dialing = active && !this.closed;
    if (this.dialing) this.dial();
    else this.earcons.stopLoop();
  }
  private dial(): void {
    this.earcons.loop('dialing', this.tapForCapture ? () => this.dialing : undefined);
  }
  play(name: string, started?: () => void, wanted?: () => boolean): Promise<void> {
    // Only the connection sound passes `wanted`. A phone switches the microphone on right before it.
    const waiting = this.tapForCapture && wanted;
    return this.earcons.play(name, started, waiting ? () => !this.closed && wanted() : undefined);
  }
  /** Plays through the context like the other call sounds. A second media element could pause speech on iPhone. */
  workingTone(): (() => void) | undefined {
    if (this.soundOff || this.closed) return;
    this.silenceWorking = this.earcons.pulse('working');
    return this.silenceWorking;
  }
  rtcConnected(): boolean {
    return this.rtc?.connected() ?? false;
  }
  state(): DeviceState {
    return deviceState(this.context, this.stream);
  }

  pauseCapture(): number {
    this.capturing = false;
    this.captureGeneration++;
    this.muted = true;
    this.refreshCaptureMute('capture_paused');
    return this.context.currentTime * 1000;
  }
  stopCapture(): number {
    this.capturing = false;
    this.captureGeneration++;
    this.unwatch?.();
    this.unwatch = undefined;
    if (this.stream && !this.closed) this.log.microphone.enabled(false, 'capture_stopped');
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    this.pendingStream?.getTracks().forEach((track) => track.stop());
    this.pendingStream = undefined;
    return this.context.currentTime * 1000;
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.earcons.release();
    this.setDialing(false);
    this.disconnect();
    this.positionReply?.(undefined);
    this.positionReply = undefined;
    this.source?.disconnect();
    this.voice?.close();
    this.player?.disconnect();
    this.stopCapture();
    try {
      await this.detector?.close();
    } finally {
      if (this.context.state !== 'closed') await this.context.close();
      this.reportContext();
    }
  }
}
