import { Conflict, parseAudioControl } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  AudioContext,
  AudioControl,
  ClientLease,
  ClientLink,
  Digest,
  LiveEvent,
  ResolvedLive,
  Session,
  SessionId,
} from '@ovh/core/contracts';

import { reportedLiveEvent, connectionSignal, recordToolDelivery } from './relay-output';

export class AudioFrameError extends Error {
  /** The kind of a rejected control message. Its content is never kept. */
  constructor(
    message: string,
    readonly control?: string,
  ) {
    super(message);
  }
}

function readAudioControl(data: string) {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    // JSON parser messages can quote the input.
    throw new AudioFrameError('Malformed control JSON');
  }
  try {
    return parseAudioControl(value);
  } catch {
    throw new AudioFrameError('Invalid audio control fields', controlKind(value));
  }
}

// Every kind is listed, so that only our own words reach the diagnostics, never content.
const controlKinds: { [kind in AudioControl['type']]: true } = {
  activity: true,
  audio_running: true,
  browser_error: true,
  call_start: true,
  clear: true,
  diagnostic: true,
  finish: true,
  hearing_pcm: true,
  hello: true,
  interruption_released: true,
  keep_call: true,
  leaving: true,
  media_output: true,
  power: true,
  provider_event: true,
  tool_result_sent: true,
  receipt: true,
  sound: true,
  webrtc_failed: true,
  webrtc_offer: true,
  webrtc_stats: true,
};

function controlKind(value: unknown): string {
  const type = (value as { type?: unknown } | null)?.type;
  return typeof type === 'string' && Object.hasOwn(controlKinds, type) ? type : 'unknown';
}

/** Count a burst of invalid frames per socket without accumulating isolated errors. */
class AudioFrameErrors {
  private readonly times = new WeakMap<ClientLink, number[]>();

  add(link: ClientLink, now: number): number {
    const recent = (this.times.get(link) ?? []).filter((time) => now - time < 10_000);
    recent.push(now);
    this.times.set(link, recent);
    return recent.length;
  }
}

type DisconnectReason = 'transport_lost' | 'invalid_audio_control';
type TerminalRecovery =
  | 'invalid_audio_control'
  | 'provider_unavailable'
  | 'call_ended'
  | 'provider_ended'
  | 'provider_expired'
  | 'silence_timeout'
  | 'time_limit';

export class AudioChannel {
  private readonly frameErrors = new AudioFrameErrors();
  private readonly pending = new Map<ClientLink, number>();
  private invalidReconnects = 0;
  private lastInvalidAt = -Infinity;
  private unconfirmed = false;
  private terminalRecovery: TerminalRecovery | undefined;
  constructor(
    private readonly options: {
      store: Store;
      lease: ClientLease;
      sessionId: SessionId;
      resolved: Pick<ResolvedLive, 'billing' | 'connection'>;
    },
    private readonly relay: {
      status(): { active: boolean; ready: boolean };
      control(control: AudioControl, link: ClientLink): void;
      away(reason: DisconnectReason): void;
      retry(error: string, path: string): void;
      exhausted(): void;
    },
  ) {}

  attach(link: ClientLink): void {
    const { store, sessionId } = this.options;
    this.pending.set(link, store.session(sessionId).clientGen);
  }

  expected(link: ClientLink): number | undefined {
    return this.pending.get(link);
  }

  claimVoice(
    link: ClientLink,
    expected: number,
    control: Extract<AudioControl, { type: 'hello' }> & { token: string; callId: string },
    digest: Digest,
  ) {
    const { store, sessionId } = this.options;
    const resumeOnly =
      control.capabilities?.some((capability) => capability === 'resume-only') ?? false;
    try {
      const claim = store.claimVoice(sessionId, expected, { ...control, resumeOnly }, digest);
      return claim;
    } catch (error) {
      const unavailable = error instanceof Conflict && error.message === 'resume_unavailable';
      this.reject(link, unavailable ? 'resume_unavailable' : 'taken_over');
    }
  }

  claim(link: ClientLink, session: Session, newCall: boolean): void {
    const { lease } = this.options;
    lease.current?.send(JSON.stringify(connectionSignal(session, 'taken_over')));
    lease.attach(link);
    this.pending.delete(link);
    this.unconfirmed = true;
    if (newCall) {
      this.terminalRecovery = undefined;
      this.invalidReconnects = 0;
      this.lastInvalidAt = -Infinity;
    }
  }

  revoke(link: ClientLink): boolean {
    this.pending.delete(link);
    return link === this.options.lease.current;
  }

  detach(link: ClientLink, reason: DisconnectReason = 'transport_lost'): void {
    this.pending.delete(link);
    const { lease } = this.options;
    if (link !== lease.current) return;
    this.diagnose('audio.client_away', 'relay.detach', reason, link);
    if (lease.detach(link)) this.relay.away(reason);
  }

  /** Whether the attached browser took the frame. */
  send(data: string): boolean {
    const link = this.options.lease.current;
    if (!link) return false;
    if (link.send(data)) return true;
    this.detach(link);
    link.close();
    return false;
  }

  sendLive(event: LiveEvent): void {
    this.send(JSON.stringify(reportedLiveEvent(event)));
    if (event.type !== 'usage' || !event.contextReading) return;
    const { resolved, store } = this.options;
    const model = resolved.connection.model;
    if (!model || !resolved.billing) return;
    const context: AudioContext = {
      type: 'context',
      providerGen: event.providerGen,
      adapter: resolved.billing.adapter,
      model,
      receivedAt: new Date(store.voice.now()).toISOString(),
      reading: event.contextReading,
    };
    this.send(JSON.stringify(context));
  }

  reject(link: ClientLink, reason: string): void {
    const { store, sessionId } = this.options;
    link.send(JSON.stringify(connectionSignal(store.session(sessionId), reason)));
    this.pending.delete(link);
    link.close();
  }

  receive(link: ClientLink, data: string | Uint8Array): void {
    const { lease } = this.options;
    if (link !== lease.current && !this.pending.has(link)) return;
    let path = 'receive.control';
    try {
      if (typeof data !== 'string') throw new AudioFrameError('Binary frames are not accepted');
      const control = readAudioControl(data);
      path += `.${control.type}`;
      if (control.type === 'hello' && this.terminalRecovery && !explicitCallStart(control))
        return this.reject(link, this.terminalRecovery);
      if (control.type !== 'hello') this.confirmWelcome(link);
      if (control.type === 'sound') return this.sound(link, control.off);
      if (control.type === 'tool_result_sent') return this.toolResultSent(link, control);
      this.relay.control(control, link);
    } catch (error) {
      if (error instanceof AudioFrameError) this.discard(link, path, error);
      else this.fail(link, path);
    }
  }

  /** The browser speaks only after its welcome, so it holds the resume token from that welcome. */
  private confirmWelcome(link: ClientLink): void {
    if (!this.unconfirmed || link !== this.options.lease.current) return;
    this.unconfirmed = false;
    this.options.store.voice.confirmResume(this.options.sessionId);
  }

  /** The sound key belongs to the call and its client link, whichever provider generation runs. */
  private sound(link: ClientLink, off: boolean): void {
    const { store, sessionId, lease } = this.options;
    if (link !== lease.current) throw new AudioFrameError('Control before hello');
    store.recordEvent(sessionId, 'playback.sound', { type: 'sound', off });
  }

  /** Also of a generation that has been replaced meanwhile, so no generation gates it. */
  private toolResultSent(
    link: ClientLink,
    { toolResult, sent }: Extract<AudioControl, { type: 'tool_result_sent' }>,
  ): void {
    const { store, sessionId, lease } = this.options;
    if (link !== lease.current) throw new AudioFrameError('Control before hello');
    const outcome = sent ? 'sent' : 'dropped';
    recordToolDelivery(store, sessionId, { type: 'toolResultDelivery', ...toolResult, outcome });
  }

  private discard(link: ClientLink, path: string, error: AudioFrameError): void {
    const now = this.options.store.voice.now();
    const current = link === this.options.lease.current;
    if (current) {
      if (now - this.lastInvalidAt >= 60_000) this.invalidReconnects = 0;
      this.lastInvalidAt = now;
    }
    const count = this.frameErrors.add(link, now);
    const { message, control } = error;
    this.diagnose('audio.frame_discarded', path, message, link, { count, control });
    if (count < 3) return;
    if (!current) return this.reject(link, 'invalid_audio_control');
    // Allow three replacements for bad frames across the whole call.
    if (this.invalidReconnects >= 3) return this.relay.exhausted();
    this.invalidReconnects++;
    // Let the browser reconnect with its existing call and resume token.
    this.detach(link, 'invalid_audio_control');
    link.close();
  }

  private fail(link: ClientLink, path: string): void {
    const error = 'Unexpected audio input handler failure';
    if (link === this.options.lease.current) return this.relay.retry(error, path);
    this.diagnose('audio.input_failed', path, error, link);
    this.pending.delete(link);
    link.close();
  }

  diagnose(
    type: string,
    path: string,
    error: string,
    link?: ClientLink,
    detail?: { count?: number | undefined; control?: string | undefined },
  ): void {
    const { store, sessionId, lease } = this.options;
    store.recordEvent(sessionId, type, {
      path,
      error,
      state: link ? (link === lease.current ? 'attached' : 'pending') : 'away',
      ...this.relay.status(),
      ...(detail?.count === undefined ? {} : { count: detail.count }),
      ...(detail?.control === undefined ? {} : { control: detail.control }),
    });
  }

  finish(): void {
    const { lease } = this.options;
    const link = lease.current;
    if (link && lease.detach(link)) link.close();
  }

  stopRecovery(reason: TerminalRecovery, session: Session): void {
    this.terminalRecovery = reason;
    this.send(JSON.stringify(connectionSignal(session, reason)));
  }

  closePending(): void {
    for (const link of this.pending.keys()) link.close();
    this.pending.clear();
  }
}

export function explicitCallStart(control: Extract<AudioControl, { type: 'hello' }>): boolean {
  return control.newStart === true && !control.resumeToken;
}
