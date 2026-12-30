import type {
  AudioWelcome,
  PlaybackProgress,
  RtcEventChannel,
  ToolResultRef,
} from '@ovh/core/contracts';
import type { BargeInDetector } from '../audio/detector';
import type { WorkletEvent } from '../audio/bridge';
import type { AudioPaths, DeviceEvents, DeviceState, VoiceDevice } from '../client/ports';
import { deviceState, observeContext } from './device-state';
import { Earcons } from './earcons';
import type { WaitSummary } from '../client/working-tone';
import { assetURL } from './assets';
import { RtcMedia, rtcEnvironment } from './rtc';
import { DeviceLog } from './device-log';
import { browserHearingPcm } from './hearing-capture';
import type { HearingOutput } from '../audio/hearing-capture';
import { rtcMeter } from './rtc-meter';
import { rtcSilence } from './rtc-silence';
import type { RtcSilence } from './rtc-context';
import { routeAudio } from './audio-output';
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
  private readonly silence: RtcSilence;
  private readonly reportContext: () => void;
  stream: MediaStream | undefined;
  source: MediaStreamAudioSourceNode | undefined;
  pendingStream: MediaStream | undefined;
  processor: AudioWorkletNode | undefined;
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
  private preparing: Promise<void> | undefined;
  private microphonePending = false;
  private contextState: AudioContextState;
  private language = 'en';
  private hearingWelcome: AudioWelcome | undefined;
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
    // Within the tap, while the page is visible.
    this.silence = rtcSilence(this.context, environment.element(), environment.page?.());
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
  prepare(): Promise<void> {
    this.microphonePending = true;
    this.preparing = this.openAudio().finally(() => {
      this.microphonePending = false;
    });
    return this.preparing;
  }
  private async openAudio(): Promise<void> {
    // Both requests must start in the original tap, even if resume is pending.
    const tapped = this.tapForCapture ? openMicrophone(this) : undefined;
    // The processor loads while the microphone opens. A failing microphone is still reported first.
    const processor = this.loadProcessor();
    processor.catch(() => {});
    if (tapped) await Promise.all([this.resumed, tapped]);
    else {
      await this.resumed;
      if (!this.closed) await openMicrophone(this);
    }
    if (this.closed || !this.stream) return;
    this.microphonePending = false;
    // The dialing sound waits, so a phone switches its audio over to the microphone first.
    if (this.dialing) this.dial();
    await Promise.all([processor, this.environment.audioOutput ? this.routeContext() : undefined]);
    // A hangup releases the microphone while its last sound still plays.
    if (this.closed || !this.stream) return;
    this.processor = this.environment.node(this.context);
    this.processor.port.onmessage = ({ data }: MessageEvent<WorkletEvent>) => {
      if (!this.closed && data.type === 'vad') this.detector?.process(data.frame);
    };
    this.processor.connect(this.context.destination);
    this.capturing = true;
    attach(this, this.stream);
    this.unwatch = this.environment.watchDevices?.(() => changeDevice(this, 'devicechange'));
    this.events.startup?.('device_prepared');
    // The welcome can be here first, and it reported no microphone yet.
    if (this.rtc) this.events.state(this.state());
  }
  /** Async, so that a context without a worklet fails here and not before the microphone. */
  private async loadProcessor(): Promise<void> {
    await this.context.audioWorklet.addModule(assetURL('/worklet.js'));
  }
  audioDiagnostics(): string {
    return `audio.paused=${this.rtc?.pausedState() ?? 'unavailable'}, context.state=${this.context.state}`;
  }
  audioPaths(): AudioPaths {
    return {
      capture: this.muted ? 'running' : captureState(this),
      playback: this.context.state === 'running' && this.rtc?.playbackPaused() !== true,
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
    this.silence.resume();
    return this.rtc?.resumePlayback();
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
  async configure(welcome: AudioWelcome): Promise<void> {
    this.hearingWelcome = welcome.hearingCapture ? welcome : undefined;
    this.language = welcome.language ?? 'en';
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
      {
        resumeOnTap: this.tapForCapture,
        sink: this.environment.audioOutput,
        log: this.log.media,
        silentTrack: () => this.silence.state(),
      },
    );
    this.rtc.configure(welcome);
    const { clientGen, providerGen, playbackEpoch } = welcome;
    this.generations = { clientGen, providerGen, playbackEpoch };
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
  private hearingOutput(event: HearingOutput): void {
    // Sound that nobody hears is no hearing evidence.
    if (!this.closed && this.hearingWelcome && !this.soundOff)
      this.events.control?.(
        browserHearingPcm(event, this.hearingWelcome, this.context.currentTime),
      );
  }
  async offer(events?: RtcEventChannel): Promise<string | undefined> {
    // The provider's session costs money, so it begins only once the microphone is open.
    await this.preparing;
    await this.recovering;
    if (!this.stream || !this.rtc) return;
    this.rtcProviderReady(false);
    const offer = await this.rtc.offer(this.stream, events);
    // The device list only decides the ducking, so the offer does not wait for it.
    void updateDucking(this);
    return offer;
  }
  command(data?: string, toolResult?: ToolResultRef): void {
    this.rtc?.command(data, toolResult);
  }
  answer(sdp: string): Promise<void> {
    return this.rtc?.answer(sdp) ?? Promise.resolve();
  }
  /** The sound key. The microphone, the audio context and the connection stay as they are. */
  setSound(off: boolean): void {
    this.soundOff = off;
    if (off) this.silenceWorking?.();
    this.rtc?.setSound(off);
    this.reportSound();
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
    this.rtc?.confirmUser();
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
  }
  stop(reason?: 'device'): void {
    this.rtc?.stop(undefined, reason);
  }
  setDialing(active: boolean): void {
    this.dialing = active && !this.closed;
    if (this.dialing) this.dial();
    else this.earcons.stopLoop();
  }
  private dial(): void {
    if (this.microphonePending) return;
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
  doneTone(): number | undefined {
    if (this.soundOff || this.closed) return;
    const sounding = this.earcons.lengthMs('done');
    void this.earcons.play('done').catch(() => {});
    return sounding;
  }
  workingWaited({ tones, firstAgoMs, lastAgoMs }: WaitSummary): void {
    const at = (ago: number) => new Date(Date.now() - ago).toISOString();
    this.events.browserDiagnostic?.({
      kind: 'earcon',
      name: 'working',
      outcome: tones ? 'ended' : 'skipped',
      audioState: this.context.state,
      tones,
      ...(firstAgoMs === undefined ? {} : { firstToneAt: at(firstAgoMs) }),
      ...(lastAgoMs === undefined ? {} : { lastToneAt: at(lastAgoMs) }),
    });
  }
  rtcConnected(): boolean {
    return this.rtc?.connected() ?? false;
  }
  /** While the microphone opens, neither it nor the audio context has a state to report. */
  state(): DeviceState {
    if (this.microphonePending) return { time: this.context.currentTime * 1000 };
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
    this.silence.close();
    this.source?.disconnect();
    this.processor?.disconnect();
    this.stopCapture();
    try {
      await this.detector?.close();
    } finally {
      if (this.context.state !== 'closed') await this.context.close();
      this.reportContext();
    }
  }
}
