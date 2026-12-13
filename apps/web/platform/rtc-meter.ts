import { rtcHearingTap } from './hearing-capture';
import type { HearingOutput } from '../audio/hearing-capture';

/** Read remote PCM upstream of local muting, using the existing device context. */
export interface RtcMeter {
  rms(): number;
  playback?(): AudioParam;
  close(): void;
}

export function rtcMeter(
  context: AudioContext,
  stream: MediaStream,
  capture?: (event: HearingOutput) => void,
): RtcMeter {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const samples = new Float32Array(analyser.fftSize);
  const silent = context.createGain();
  let output: GainNode | undefined;
  silent.gain.value = 0;
  // The tap keeps receiving samples when HTMLAudioElement.muted stops energy counters.
  // Only the audio element plays sound. This branch is always inaudible.
  source.connect(analyser).connect(silent).connect(context.destination);
  let closeTap: (() => void) | undefined;
  try {
    if (capture) closeTap = rtcHearingTap(context, source, capture);
  } catch {
    // Capture support varies by browser. Keep the existing playback path.
  }
  return {
    rms() {
      analyser.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
    },
    playback() {
      if (!output) {
        output = context.createGain();
        output.gain.value = 0;
        source.connect(output).connect(context.destination);
      }
      return output.gain;
    },
    close() {
      closeTap?.();
      source.disconnect();
      analyser.disconnect();
      silent.disconnect();
      output?.disconnect();
    },
  };
}
