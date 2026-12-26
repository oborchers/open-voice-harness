import type {} from './worklet/globals';
import { hearingOutput } from './audio/hearing-capture';
import { Resampler } from './audio/resampler';
import { SampleRing } from './audio/buffer';
import type { WorkletEvent } from './audio/bridge';

/** Hands the microphone to the local speech detector in the frames it takes. */
class VoiceAudio extends AudioWorkletProcessor {
  private readonly vad = new Resampler(sampleRate, 16000);
  private readonly ring = new SampleRing(4096);
  override process(inputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    if (input) this.ring.push(this.vad.convert(input));
    while (this.ring.size >= 512) {
      const frame = Float32Array.from({ length: 512 }, () => this.ring.take()!);
      this.port.postMessage({ type: 'vad', frame } satisfies WorkletEvent);
    }
    return true;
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
