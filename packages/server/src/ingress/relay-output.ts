import { idleDefaults } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { SessionId, LiveAdapter } from '@ovh/core/contracts';
import type {
  AudioPacket,
  AudioControl,
  AudioWelcome,
  LiveEvent,
  RuntimeConfig,
  Session,
} from '@ovh/core/contracts';

export function outputPacket(
  event: Extract<LiveEvent, { type: 'audio' }>,
  session: Session,
): AudioPacket {
  const raw = atob(event.audio);
  const samples = Int16Array.from({ length: raw.length / 2 }, (_, i) => {
    const n = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
    return n > 32767 ? n - 65536 : n;
  });
  return {
    header: {
      version: 1,
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      playbackEpoch: session.playbackEpoch,
      segment: event.segment,
      position: event.position,
      sampleRate: 24000,
      samples: samples.length,
    },
    samples,
  };
}
export function welcomeFrame(
  session: Session,
  profile: RuntimeConfig['profile'],
  token: string,
  resumed: boolean,
  earconAssets?: RuntimeConfig['profile']['earcon_assets'],
): AudioWelcome {
  return {
    type: 'welcome',
    clientGen: session.clientGen,
    providerGen: session.providerGen,
    playbackEpoch: session.playbackEpoch,
    ...detectionWelcome(profile),
    player: profile.player ?? {},
    language: profile.language ?? 'en',
    earcons: profile.earcons ?? true,
    strings: profile.strings,
    earconAssets: earconAssets ?? profile.earcon_assets ?? {},
    resumeToken: token,
    resumed,
    transport:
      profile.live?.transport ??
      ((profile.live?.adapter ?? profile.adapter) === 'fake' ? 'websocket' : 'webrtc'),
  };
}

export function audiblePacket(packet: AudioPacket, threshold: number): boolean {
  const rms = Math.sqrt(
    packet.samples.reduce((sum, sample) => sum + sample * sample, 0) / packet.samples.length,
  );
  return rms > threshold * 32768;
}

export function playbackPacket(packet: AudioPacket, session: Session): AudioPacket {
  return {
    ...packet,
    header: {
      ...packet.header,
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      playbackEpoch: session.playbackEpoch,
    },
  };
}

export function rememberTranscript(
  store: Store,
  id: SessionId,
  event: Extract<LiveEvent, { type: 'transcript' }>,
): void {
  store.transcript(id, {
    role: event.role,
    text: event.text,
    ...(event.responseId ? { responseId: event.responseId, providerGen: event.providerGen } : {}),
    origin: 'voice',
    hearing: event.role === 'user' ? 'received' : 'uncertain',
  });
}
export function recordProviderOpened(store: Store, id: SessionId, live: LiveAdapter): void {
  store.recordEvent(id, 'provider.opened', {
    usdPerMinute: live.capabilities.idleCapabilities?.activeBilling.perMinute ?? null,
  });
}

export function detectionInput(profile: RuntimeConfig['profile']) {
  const {
    interruptionSource,
    startSensitivity,
    endSensitivity,
    prefixPaddingMs,
    silenceDurationMs,
  } = profile.live ?? {};
  return {
    ...(interruptionSource ? { interruptionSource } : {}),
    ...(startSensitivity ? { startSensitivity } : {}),
    ...(endSensitivity ? { endSensitivity } : {}),
    ...(prefixPaddingMs === undefined ? {} : { prefixPaddingMs }),
    ...(silenceDurationMs === undefined ? {} : { silenceDurationMs }),
  };
}

export function recordPlaybackControl(
  store: Store,
  id: SessionId,
  control: AudioControl,
  live: LiveAdapter,
): void {
  if (control.type === 'diagnostic' && control.microphoneState && control.microphoneState !== 'on')
    live.activity?.(false);
  store.recordEvent(id, `playback.${control.type}`, control);
  if (control.type === 'diagnostic' && control.microphoneState)
    store.recordEvent(id, 'microphone.state', {
      state: control.microphoneState,
      reason: control.microphoneReason ?? 'device_state',
    });
}

export function reserveProvider(
  store: Store,
  id: SessionId,
  profile: RuntimeConfig['profile'],
  idleWake: boolean,
): boolean {
  return idleWake
    ? store.voice.reserveIdleProvider(
        id,
        profile.idle?.maxWakesPerHour ?? idleDefaults.maxWakesPerHour,
      )
    : store.voice.reserveProvider(id, profile.recovery?.maxRenewals ?? 12);
}

function detectionWelcome(profile: RuntimeConfig['profile']) {
  const sensitivity =
    profile.live?.startSensitivity ??
    ((profile.live?.adapter ?? profile.adapter) === 'gemini-live' ? 'low' : undefined);
  return {
    interruptionSource:
      profile.live?.interruptionSource ??
      ((profile.live?.adapter ?? profile.adapter) === 'gemini-live' ? 'provider' : 'local'),
    detector: {
      ...(profile.detector ?? { implementation: 'silero' }),
      ...(sensitivity ? { startThreshold: sensitivity === 'low' ? 0.8 : 0.65 } : {}),
    },
  };
}

export function controlGeneration(control: Exclude<AudioControl, { type: 'hello' | 'finish' }>) {
  return control.type === 'receipt' ? control.progress : control;
}
