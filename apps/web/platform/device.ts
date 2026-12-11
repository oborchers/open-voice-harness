import type { AudioPacket, AudioWelcome, PlaybackProgress } from '@ovh/core/contracts';
import { SpeechSuspicion } from '../audio/speech-suspicion';
import { SileroDetector } from '../audio/detector';
import type { BargeInDetector, ProbabilityModel } from '../audio/detector';
import type { WorkletControl, WorkletEvent } from '../audio/bridge';
import type { DeviceEvents, DeviceState, VoiceDevice } from '../client/ports';
import { Earcons } from './earcons';
import type { AudioAsset } from './earcons';
import { loadSilero } from './model';
import { RtcMedia, rtcEnvironment } from './rtc';
import { rtcMeter } from './rtc-meter';
import type { RtcEnvironment } from './rtc';

export interface DeviceEnvironment {
  context(): AudioContext;
  microphone(): Promise<MediaStream>;
  node(context: AudioContext): AudioWorkletNode;
  model(): Promise<ProbabilityModel>;
  asset: AudioAsset;
  rtc?: RtcEnvironment;
}
export const deviceEnvironment: DeviceEnvironment = {
  context() {
    try {
      return new AudioContext({ sampleRate: 24000 });
    } catch {
      return new AudioContext();
    }
  },
  microphone: () =>
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }),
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
  private player: AudioWorkletNode | undefined;
  private detector: BargeInDetector | undefined;
  private closed = false;
  private rtc: RtcMedia | undefined;
  private configured = false;
  private language = 'en';
  private positionReply: ((progress: PlaybackProgress | undefined) => void) | undefined;
  constructor(
    private readonly events: DeviceEvents,
    private readonly environment = deviceEnvironment,
  ) {
    this.context = environment.context();
    this.resumed = this.context.resume();
    this.earcons = new Earcons(this.context, environment.asset);
    this.context.onstatechange = () => {
      if (!this.closed) this.events.state(this.state());
    };
  }
  async prepare(): Promise<void> {
    await this.resumed;
    if (this.closed) return;
    this.stream = await this.environment.microphone();
    if (this.closed) {
      this.stopCapture();
      return;
    }
    await this.context.audioWorklet.addModule('/worklet.js');
    if (this.closed) return;
    this.player = this.environment.node(this.context);
    this.player.port.onmessage = ({ data }: MessageEvent<WorkletEvent>) => this.message(data);
    this.player.connect(this.context.destination);
    this.source = this.context.createMediaStreamSource(this.stream);
    this.source.connect(this.player);
    this.stream.getAudioTracks().forEach((track) => {
      track.onmute = track.onunmute = () => this.events.state(this.state());
      track.onended = () => {
        if (!this.closed) {
          this.events.state(this.state());
          this.events.error();
        }
      };
    });
  }
  private post(control: WorkletControl): void {
    this.player?.port.postMessage(control);
  }
  async configure(welcome: AudioWelcome): Promise<void> {
    this.language = welcome.language ?? 'en';
    if (welcome.transport === 'webrtc') {
      this.rtc ??= new RtcMedia(
        { ...welcome },
        this.events,
        this.environment.rtc ?? {
          ...rtcEnvironment,
          meter: (stream) => rtcMeter(this.context, stream),
        },
      );
      this.rtc.configure(welcome);
    }
    this.post({ type: 'configure', welcome });
    if (this.configured) return;
    this.configured = true;
    if (welcome.detector.implementation === 'silero') {
      const model = await this.environment.model();
      if (this.closed) {
        await model.close();
        return;
      }
      const suspicion = new SpeechSuspicion((speaking) => {
        if (this.rtc) this.rtc.suspect(speaking);
        else this.post({ type: 'duck', speaking, time: this.context.currentTime * 1000 });
      });
      this.detector = new SileroDetector(model, welcome.detector, {
        probability: (value) => suspicion.observe(value),
        speech: (event) => {
          // Record the cause before RTC emits clear, so reports can correlate the stop.
          this.events.speech(event);
          if (this.rtc) {
            this.rtc.speech(event.speaking && event.mode === 'barge-in');
          } else this.post({ type: 'speech', event });
        },
        error: () => this.events.error(),
        now: () => this.context.currentTime * 1000,
      });
    } else if (welcome.detector.implementation !== 'manual')
      throw new Error('Unknown barge-in detector');
    await this.earcons.configure(welcome.earcons, welcome.earconAssets ?? {});
    if (!this.closed) this.events.state(this.state());
  }
  private message(event: WorkletEvent): void {
    if (this.closed) return;
    if (event.type === 'position') {
      this.positionReply?.(event.progress);
      this.positionReply = undefined;
    } else if (event.type === 'vad') this.detector?.process(event.frame);
    else if (!this.rtc) this.events.audio(event);
  }
  offer(): Promise<string | undefined> {
    return this.stream && this.rtc ? this.rtc.offer(this.stream) : Promise.resolve(undefined);
  }
  answer(sdp: string): Promise<void> {
    return this.rtc?.answer(sdp) ?? Promise.resolve();
  }
  disconnect(): void {
    this.rtc?.closePeer();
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
  play(name: string): Promise<void> {
    return this.earcons.play(name);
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
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    return this.context.currentTime * 1000;
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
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
