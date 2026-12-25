import type {} from './worklet/globals';
import { hearingOutput } from './audio/hearing-capture';
import { Player } from './audio/player';
import { CapturePrefix, Resampler } from './audio/resampler';
import { SampleRing } from './audio/buffer';
import { EchoStart } from './audio/echo-start';
import type { WorkletControl, WorkletEvent } from './audio/bridge';

class VoiceAudio extends AudioWorkletProcessor {
  private player = new Player(sampleRate);
  private readonly capture = new Resampler(sampleRate, 24000);
  private readonly vad = new Resampler(sampleRate, 16000);
  private readonly micRing = new SampleRing(4800);
  private readonly vadRing = new SampleRing(4096);
  private readonly prefix = new CapturePrefix();
  private readonly echo = new EchoStart(sampleRate);
  private position = 0;
  private segment = 0;
  private lastProgress = 0;
  private wasPlaying = false;
  private wasDucked = false;
  private configured = false;
  private hearingCapture = false;
  private streaming = true;
  private interruptionSource: 'provider' | 'local' = 'local';
  private wakeFrame: number | undefined;
  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<WorkletControl>) => {
      if (data.type === 'learn-echo') this.echo.start();
      else this.control(data);
    };
  }
  private post(event: WorkletEvent): void {
    this.port.postMessage(event);
  }
  private control(control: Exclude<WorkletControl, { type: 'learn-echo' }>): void {
    switch (control.type) {
      case 'configure':
        this.configure(control);
        break;
      case 'packet':
        this.player.receive(control.packet, control.time);
        break;
      case 'duck-policy':
        this.player.allowDucking(control.allowed);
        break;
      case 'duck':
        this.player.suspect(control.speaking, control.time);
        break;
      case 'speech':
        if (this.interruptionSource === 'local')
          this.player.speech(control.event.speaking, control.event.time, control.event.mode);
        break;
      case 'confirm-speech':
        this.player.confirmSpeech(control.time);
        break;
      case 'stop':
        this.player.stop(control.requestedFrame);
        break;
      case 'position':
        this.post({ type: 'position', progress: this.player.progress() });
        break;
      case 'sound':
        this.player.setSound(control.off);
        break;
      case 'power':
        if (control.state === 'closed') {
          this.streaming = false;
          this.micRing.clear();
        } else if (!this.streaming) {
          this.streaming = true;
          const samples = Int16Array.from(this.prefix.snapshot(), (sample) =>
            Math.max(-32768, Math.min(32767, Math.round(sample * 32768))),
          );
          this.post({ type: 'mic', samples, segment: this.segment++, position: this.position });
          this.position += samples.length;
          this.wakeFrame = currentFrame;
          this.post({
            type: 'wake',
            frame: currentFrame,
            rate: sampleRate,
            prefixSamples: samples.length,
          });
        }
        break;
      case 'prefix':
        this.post({ type: 'prefix', samples: this.prefix.snapshot() });
        break;
    }
  }
  private configure({ welcome }: Extract<WorkletControl, { type: 'configure' }>): void {
    this.player = new Player(sampleRate, welcome.player);
    this.player.configure(welcome.clientGen, welcome.providerGen, welcome.playbackEpoch);
    this.interruptionSource = welcome.interruptionSource ?? 'local';
    this.configured = true;
    this.hearingCapture = welcome.hearingCapture === true && welcome.transport !== 'webrtc';
  }
  override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const channels = outputs[0] ?? [];
    if (input) this.microphone(this.echo.microphone(input));
    const stop = this.player.render(channels, currentFrame);
    this.echo.played(channels[0]);
    if (this.player.ducked !== this.wasDucked) {
      this.wasDucked = this.player.ducked;
      this.post({ type: 'ducked', ducked: this.wasDucked });
    }
    if (this.hearingCapture && channels[0])
      this.post(
        hearingOutput(channels[0], currentFrame, sampleRate, this.player.hearingProgress()),
      );
    this.wakeRendered(channels);
    if (stop) this.post({ type: 'stop', stop });
    // Report a start of speech at once, everything else once a second.
    const started = this.player.playing && !this.wasPlaying;
    this.wasPlaying = this.player.playing;
    if (this.configured && (started || currentFrame - this.lastProgress >= sampleRate)) {
      this.lastProgress = currentFrame;
      this.post({
        type: 'progress',
        rate: sampleRate,
        progress: this.player.progress(),
        metrics: { ...this.player.metrics },
        frame: currentFrame,
        quantum: channels[0]?.length ?? 0,
        queue: this.player.queuedSamples,
        renderDelayMs: this.player.renderDelayMs,
        targetMs: this.player.targetMs,
        playing: this.player.playing,
      });
    }
    return true;
  }
  private wakeRendered(channels: Float32Array[]): void {
    if (
      this.wakeFrame === undefined ||
      !channels.some((channel) => channel.some((sample) => Math.abs(sample) > 0.005))
    )
      return;
    this.post({
      type: 'wake',
      frame: currentFrame,
      rate: sampleRate,
      toRenderMs: ((currentFrame - this.wakeFrame) / sampleRate) * 1000,
    });
    this.wakeFrame = undefined;
  }
  private microphone(input: Float32Array): void {
    const pcm = this.capture.convert(input);
    this.prefix.append(pcm);
    if (this.streaming) this.micRing.push(pcm);
    this.vadRing.push(this.vad.convert(input));
    while (this.micRing.size >= 480) {
      const samples = Int16Array.from({ length: 480 }, () =>
        Math.max(-32768, Math.min(32767, Math.round(this.micRing.take()! * 32768))),
      );
      this.post({ type: 'mic', samples, segment: this.segment++, position: this.position });
      this.position += samples.length;
    }
    while (this.vadRing.size >= 512)
      this.post({
        type: 'vad',
        frame: Float32Array.from({ length: 512 }, () => this.vadRing.take()!),
      });
  }
}
registerProcessor('ovh-audio', VoiceAudio);

class RtcHearingAudio extends AudioWorkletProcessor {
  override process(inputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    if (input) this.port.postMessage(hearingOutput(input, currentFrame, sampleRate));
    return true;
  }
}
registerProcessor('ovh-hearing-rtc', RtcHearingAudio);
