import type { AudioWelcome, HearingPcm } from '@ovh/core/contracts';
import type { HearingOutput } from '../audio/hearing-capture';

export function browserHearingPcm(
  event: HearingOutput,
  welcome: AudioWelcome,
  contextTime: number,
  now = Date.now(),
): HearingPcm {
  const { frame, rate, pcm, progress } = event;
  const { clientGen, providerGen, playbackEpoch } = progress ?? welcome;
  return {
    type: 'hearing_pcm',
    clientGen,
    providerGen,
    playbackEpoch,
    frame,
    rate,
    timeMs: now + (frame / rate - contextTime) * 1000,
    pcm: btoa(String.fromCharCode(...pcm)),
    ...(progress?.samplePosition === undefined
      ? {}
      : { sourceSegment: progress.segment, sourcePosition: progress.samplePosition }),
  };
}

export function rtcHearingTap(
  context: AudioContext,
  source: MediaStreamAudioSourceNode,
  receive: (event: HearingOutput) => void,
): () => void {
  const tap = new AudioWorkletNode(context, 'ovh-hearing-rtc', {
    channelCount: 1,
    channelCountMode: 'explicit',
  });
  tap.port.onmessage = ({ data }: MessageEvent<HearingOutput>) => receive(data);
  source.connect(tap).connect(context.destination);
  return () => {
    tap.port.onmessage = null;
    source.disconnect(tap);
    tap.disconnect();
    tap.port.close();
  };
}
