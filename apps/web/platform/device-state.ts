import type { DeviceState, DeviceEvents } from '../client/ports';

export function deviceState(context: AudioContext, stream: MediaStream | undefined): DeviceState {
  const settings = stream?.getAudioTracks()[0]?.getSettings();
  const capture = {
    captureRate: settings?.sampleRate,
    channels: settings?.channelCount,
    echoCancellation: settings?.echoCancellation,
    noiseSuppression: settings?.noiseSuppression,
    autoGainControl: settings?.autoGainControl,
  };
  return {
    time: context.currentTime * 1000,
    audioState: context.state,
    microphoneState:
      !stream || stream.getAudioTracks().every((t) => t.readyState === 'ended')
        ? 'off'
        : context.state !== 'running' ||
            stream.getAudioTracks().some((t) => t.muted || t.enabled === false)
          ? 'paused'
          : 'on',
    microphoneReason: context.state !== 'running' ? `context_${context.state}` : 'track_state',
    sampleRate: context.sampleRate,
    baseLatencyMs: context.baseLatency * 1000,
    ...Object.fromEntries(Object.entries(capture).filter(([, value]) => value !== undefined)),
    ...(typeof context.outputLatency === 'number'
      ? { outputLatencyMs: context.outputLatency * 1000 }
      : {}),
  };
}

export function observeContext(context: AudioContext, events: DeviceEvents): () => void {
  let previousState: AudioContextState | undefined;
  const report = () => {
    if (context.state === previousState) return;
    previousState = context.state;
    events.browserDiagnostic?.({ kind: 'audio_context', audioState: context.state });
  };
  const previous = context.onstatechange;
  context.onstatechange = function (event) {
    report();
    previous?.call(context, event);
  };
  report();
  return report;
}

export function observeTrack(track: MediaStreamTrack, events: DeviceEvents): void {
  const report = () =>
    events.browserDiagnostic?.({
      kind: 'microphone',
      trackState: track.readyState,
      muted: track.muted,
    });
  const previous = { mute: track.onmute, unmute: track.onunmute, ended: track.onended };
  for (const kind of ['mute', 'unmute', 'ended'] as const)
    track[`on${kind}`] = function (event) {
      report();
      previous[kind]?.call(track, event);
    };
  report();
}
