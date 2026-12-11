/** Read remote PCM upstream of local muting, using the existing device context. */
export interface RtcMeter {
  rms(): number;
  close(): void;
}

export function rtcMeter(context: AudioContext, stream: MediaStream): RtcMeter {
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  const samples = new Float32Array(analyser.fftSize);
  const silent = context.createGain();
  silent.gain.value = 0;
  // The tap keeps receiving samples when HTMLAudioElement.muted stops energy counters.
  // Only the audio element plays sound. This branch is always inaudible.
  source.connect(analyser).connect(silent).connect(context.destination);
  return {
    rms() {
      analyser.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
    },
    close() {
      source.disconnect();
      analyser.disconnect();
      silent.disconnect();
    },
  };
}
