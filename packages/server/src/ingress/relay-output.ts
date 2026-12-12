import { idleDefaults } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { SessionId, LiveAdapter } from '@ovh/core/contracts';
import type {
  AudioPacket,
  AudioControl,
  AudioSignal,
  AudioWelcome,
  LiveEvent,
  RuntimeConfig,
  ResolvedLive,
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
  options: {
    profile: RuntimeConfig['profile'];
    resolved: Pick<ResolvedLive, 'interruptionSource' | 'localDetector' | 'transport'>;
    earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  },
  token: string,
  resumed: boolean,
): AudioWelcome {
  const { profile, resolved, earconAssets } = options;
  return {
    type: 'welcome',
    clientGen: session.clientGen,
    providerGen: session.providerGen,
    playbackEpoch: session.playbackEpoch,
    detector: resolved.localDetector,
    interruptionSource: resolved.interruptionSource,
    player: profile.player ?? {},
    language: profile.language ?? 'en',
    earcons: profile.earcons ?? true,
    strings: profile.strings,
    earconAssets: earconAssets ?? profile.earcon_assets ?? {},
    resumeToken: token,
    resumed,
    transport: resolved.transport,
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
export function recordProviderOpened(
  store: Store,
  id: SessionId,
  live: LiveAdapter,
  resolved: ResolvedLive,
): void {
  const { billing, connection } = resolved;
  store.recordEvent(id, 'provider.opened', {
    ...(billing
      ? {
          adapter: billing.adapter,
          priceVersion: billing.priceVersion ?? null,
          usageUnit: billing.unit ?? null,
        }
      : {}),
    ...(connection.model ? { model: connection.model } : {}),
    usdPerMinute:
      billing?.usdPerMinute ?? live.capabilities.idleCapabilities?.activeBilling.perMinute ?? null,
  });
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

export function controlGeneration(control: Exclude<AudioControl, { type: 'hello' | 'finish' }>) {
  return control.type === 'receipt' ? control.progress : control;
}

export function connectionSignal(session: Session, reason: string): AudioSignal {
  return { type: 'connection', reason, providerGen: session.providerGen };
}

export function recordInactiveProviderEvent(store: Store, id: SessionId, event: LiveEvent): void {
  if (['usage', 'closed', 'rtc.close_requested'].includes(event.type))
    store.recordEvent(id, `live.${event.type}`, event);
}
