import { diagnosticMessage, LiveConnectionRejected } from '@ovh/core/contracts';
import { idleDefaults } from '@ovh/core';
import { captureRelayOutput, type CaptureOptions } from './hearing-capture';
import { connectionNotice } from './voice-context';
import type { Store } from '@ovh/core';
import type { SessionId, LiveAdapter } from '@ovh/core/contracts';
import type {
  AudioPacket,
  ClientLease,
  AudioControl,
  AudioSignal,
  AudioWelcome,
  LiveEvent,
  RuntimeConfig,
  ResolvedLive,
  Session,
  Scheduler,
} from '@ovh/core/contracts';

export function outputPacket(
  event: Extract<LiveEvent, { type: 'audio' }>,
  session: Session,
  relayReceivedAtMs: number,
  capture?: CaptureOptions,
): AudioPacket {
  if (capture) captureRelayOutput(capture, session, event, relayReceivedAtMs);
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
      relayReceivedAtMs,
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
    lease?: ClientLease;
    hearingCapture?: CaptureOptions['hearingCapture'];
    earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  },
  token: string,
  resumed: boolean,
): AudioWelcome {
  const { profile, resolved, earconAssets } = options;
  return {
    type: 'welcome',
    diagnosticSessionId: session.id,
    clientGen: session.clientGen,
    providerGen: session.providerGen,
    playbackEpoch: session.playbackEpoch,
    detector: resolved.localDetector,
    interruptionSource: resolved.interruptionSource,
    player: profile.player ?? {},
    language: profile.language ?? 'en',
    earcons: profile.earcons ?? true,
    startupTracing: true,
    strings: profile.strings,
    earconAssets: earconAssets ?? profile.earcon_assets ?? {},
    resumeToken: token,
    resumed,
    transport: resolved.transport,
    ...(options.lease?.current?.localBrowser && options.hearingCapture?.enabled(session.id)
      ? { hearingCapture: true }
      : {}),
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
    ...(event.responseId ? { responseId: event.responseId } : {}),
    ...(event.inputId ? { inputId: event.inputId } : {}),
    ...(event.providerTiming ? { providerTiming: event.providerTiming } : {}),
    providerGen: event.providerGen,
    origin: 'voice',
    hearing: event.role === 'user' ? 'received' : 'uncertain',
  });
}
export function recordProviderOpened(
  { store, live, resolved }: { store: Store; live: LiveAdapter; resolved: ResolvedLive },
  id: SessionId,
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
    modalities: providerModalities(live.capabilities),
    transport: resolved.transport,
    ...(live.capabilities.contextCompression ? { contextCompression: true } : {}),
    usdPerMinute: billing
      ? (billing.usageUsdPerMinute ?? (billing.unit === 'none' ? 0 : null))
      : (live.capabilities.idleCapabilities?.activeBilling.perMinute ?? null),
  });
}

export function recordProviderClose(store: Store, session: Session, reason: string): void {
  store.voice.budget(session.id, false);
  store.usage.closeVoice(session.id, session.providerGen);
  store.recordEvent(session.id, 'provider.close_requested', { reason });
}

function providerModalities(capabilities: LiveAdapter['capabilities']): {
  input: string[];
  output: string[];
} {
  const audio = capabilities.audio ? ['audio'] : [];
  return {
    input: [
      ...audio,
      ...(capabilities.typedInput === 'acknowledged' ||
      capabilities.contextInjection === 'unacknowledged'
        ? ['text']
        : []),
      ...(capabilities.imageInput ? ['image'] : []),
    ],
    output: audio,
  };
}

export function recordPlaybackControl(
  store: Store,
  id: SessionId,
  control: AudioControl,
  live: LiveAdapter,
): void {
  if (control.type === 'browser_error') {
    const { message, ...context } = control;
    store.diagnostic(id, 'browser.error', context, 'message', message);
    return;
  }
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
    : store.voice.reserveProvider(id, profile.recovery?.maxRenewals);
}

export function controlGeneration(
  control: Exclude<AudioControl, { type: 'hello' | 'finish' | 'leaving' }>,
) {
  return control.type === 'receipt' ? control.progress : control;
}

export function connectionSignal(session: Session, reason: string, message?: string): AudioSignal {
  return {
    type: 'connection',
    reason,
    ...(message ? { message } : {}),
    providerGen: session.providerGen,
    ...(reason === 'provider_generation' ? { playbackEpoch: session.playbackEpoch } : {}),
  };
}

export function recordInactiveProviderEvent(store: Store, id: SessionId, event: LiveEvent): void {
  if (event.type === 'error') recordLiveError(store, id, event);
  else if (['usage', 'closed', 'rtc.close_requested', 'transportRenewed'].includes(event.type))
    store.recordEvent(id, `live.${event.type}`, reportedLiveEvent(event));
}

export function powerSignal(power: string, providerGen: number): string {
  return JSON.stringify({ type: 'connection', reason: 'power', power, providerGen });
}

export function voicePresence(
  since: string | undefined,
  power: string,
  ready: boolean,
): import('@ovh/core/contracts').VoiceStatus {
  if (since === undefined) return { state: 'inactive', active: false };
  const idle = power === 'closed' || power === 'standby';
  return {
    state: idle ? 'idle' : ready && power === 'active' ? 'ready' : 'connecting',
    active: true,
    since: since,
  };
}

export function canReplay(
  claim: { resumed: boolean },
  providerGen: number,
  awayProviderGen: number | undefined,
): boolean {
  return claim.resumed && (awayProviderGen ?? providerGen) === providerGen;
}

export class VoiceReadyWaiters {
  private readonly waiters = new Set<(ready: boolean) => void>();

  wait(signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      const abort = () => settle(false);
      const settle = (ready: boolean) => {
        this.waiters.delete(settle);
        signal.removeEventListener('abort', abort);
        resolve(ready);
      };
      this.waiters.add(settle);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  settle(ready: boolean): void {
    this.waiters.forEach((settle) => settle(ready));
  }
}

export function atProviderExpiry(
  scheduler: Scheduler,
  now: () => number,
  expiresAt: number,
  expire: () => void,
): () => void {
  // The host timer accepts a signed 32-bit delay.
  const maximumDelay = 2 ** 31 - 1;
  let cancel: () => void;
  const schedule = () => {
    const remaining = expiresAt - now();
    cancel = scheduler.after(Math.max(0, Math.min(remaining, maximumDelay)), () => {
      if (remaining > maximumDelay) schedule();
      else expire();
    });
  };
  schedule();
  return () => cancel();
}

export type ProviderFailure =
  | 'command'
  | 'rejected'
  | 'ended'
  | 'go_away'
  | 'transport_lost'
  | 'provider_expired'
  | 'provider_failure'
  | 'provider_start_failed'
  | 'instructions_too_long';

export function providerRejectionHint(resolved: ResolvedLive): string | undefined {
  if (resolved.billing?.adapter === 'gpt-live' && resolved.connection.model === 'gpt-live-1.2')
    return 'OpenAI rejected the call. If your account has no access to GPT-Live 1.2, select GPT-Live 1.1 in Live settings.';
}

export function providerFailure(event: LiveEvent): ProviderFailure | undefined {
  if (event.type === 'error') {
    if (['provider_command_rejected', 'provider_observation'].includes(event.code))
      return 'command';
    if (event.code === 'provider_rejected') return 'rejected';
    return event.code === 'transport_error' ? 'transport_lost' : 'provider_failure';
  }
  if (event.type === 'closed') {
    if (event.reason === 'provider_rejected') return 'rejected';
    if (['content', 'remote_hangup', 'close_requested'].includes(event.reason ?? ''))
      return 'ended';
    if (event.reason === 'expired') return 'provider_expired';
    if (event.reason === 'go_away') return 'go_away';
    return event.reason === 'transport_closed' ? 'transport_lost' : 'provider_failure';
  }
}

export function recordOutput(store: Store, session: Session, packet: AudioPacket): void {
  const { segment, position, samples, playbackEpoch } = packet.header;
  store.recordEvent(session.id, 'playback.received', { segment, position, samples, playbackEpoch });
}

export function recordReplayGap(
  options: { store: Store; profile: RuntimeConfig['profile'] },
  id: SessionId,
  gapMs: number,
  retained: boolean,
): string | undefined {
  options.store.recordEvent(id, 'playback.replay_gap', { gapMs, retained });
  return connectionNotice(options.profile, gapMs);
}

/** A safety allowance can stop a call but is not billing evidence. */
export function reportedLiveEvent(event: LiveEvent): LiveEvent {
  if (event.type !== 'usage' || event.limitEstimateUsd === undefined) return event;
  const observation = { ...event };
  delete observation.limitEstimateUsd;
  return observation;
}

/** Returns whether the event also belongs in the browser's live stream. */
export function recordLiveEvent(
  store: Store,
  id: SessionId,
  event: LiveEvent,
  transport: ResolvedLive['transport'],
): boolean {
  if (event.type === 'error') recordLiveError(store, id, event);
  else store.recordEvent(id, `live.${event.type}`, reportedLiveEvent(event));
  if (event.type === 'paused' && transport === 'webrtc')
    store.usage.voiceGap(id, event.providerGen, 'standby_usage_unavailable');
  return event.type !== 'rtc.startup';
}

function recordLiveError(
  store: Store,
  id: SessionId,
  event: Extract<LiveEvent, { type: 'error' }>,
): void {
  const { providerMessage, message, ...data } = event;
  store.diagnostic(id, 'live.error', data, 'message', providerMessage ?? message);
}

export class LiveInstructionsTooLong extends LiveConnectionRejected {}

export function providerStartFailure(
  options: { store: Store; resolved?: ResolvedLive },
  session: Session,
  error: unknown,
): [failure: 'rejected' | 'provider_start_failed' | 'instructions_too_long', message?: string] {
  const rejected = error instanceof LiveConnectionRejected;
  recordLiveError(options.store, session.id, {
    type: 'error',
    providerGen: session.providerGen,
    code: rejected ? 'provider_rejected' : 'provider_start_failed',
    providerType: 'startup',
    message: diagnosticMessage(error),
  });
  if (error instanceof LiveInstructionsTooLong) return ['instructions_too_long', error.message];
  const hint = rejected && options.resolved ? providerRejectionHint(options.resolved) : undefined;
  return hint ? ['rejected', hint] : [rejected ? 'rejected' : 'provider_start_failed'];
}
