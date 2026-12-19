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

export function observeContext(context: AudioContext, events: DeviceEvents): void {
  const report = () =>
    events.browserDiagnostic?.({ kind: 'audio_context', audioState: context.state });
  context.addEventListener('statechange', report);
  report();
}

export function observeTrack(track: MediaStreamTrack, events: DeviceEvents): void {
  const report = () =>
    events.browserDiagnostic?.({
      kind: 'microphone',
      trackState: track.readyState,
      muted: track.muted,
    });
  for (const kind of ['mute', 'unmute', 'ended']) track.addEventListener(kind, report);
  report();
}
