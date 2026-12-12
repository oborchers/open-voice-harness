import type { Store } from '@ovh/core';
import type { SessionId, LiveAdapter } from '@ovh/core/contracts';
import type {
  AudioPacket,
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
    detector: profile.detector ?? { implementation: 'silero' },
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
    origin: 'voice',
    hearing: event.role === 'user' ? 'received' : 'uncertain',
  });
}
export function recordProviderOpened(store: Store, id: SessionId, live: LiveAdapter): void {
  store.recordEvent(id, 'provider.opened', {
    usdPerMinute: live.capabilities.idleCapabilities?.activeBilling.perMinute ?? null,
  });
}
