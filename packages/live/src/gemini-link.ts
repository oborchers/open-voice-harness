import { LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveConnect, LiveEvent, Scheduler, ToolResultRef } from '@ovh/core/contracts';
import { validateAudioOffer } from './audio-offer';
import type { GeminiInteractions } from './gemini-webrtc-provider';
import { geminiSetup } from './gemini-setup';
import { geminiCallVoice, refusedVoice } from './gemini-voices';
import { geminiProviderKeys } from './provider-events';
import { providerDiagnostic } from './provider-diagnostic';
import { object } from './protocol';

// The page gives up its peer after ten seconds without a sign of the server.
const HEARTBEAT_MS = 3000;
const CONNECT_TIMEOUT_MS = 10_000;
// One data channel message is at most 256 KiB, plus its escaping in the parts.
const MAX_MESSAGE_CHARS = 512 * 1024;

export interface GeminiLinkHooks {
  emit(event: LiveEvent): void;
  connected(): void;
  receive(event: Record<string, unknown>): void;
}

/**
 * One interaction and the peer that carries it. The page forwards every data channel message, and
 * sends the commands emitted here back unchanged. A new peer gets a new connection number.
 */
export class GeminiLink {
  private input: LiveConnect | undefined;
  private id: string | undefined;
  private connection = 0;
  private revision = 0;
  private negotiating = false;
  private abort = new AbortController();
  private parts = '';
  private oversized = false;
  private cancelHeartbeat: (() => void) | undefined;
  private cancelDeadline: (() => void) | undefined;
  private held: { data: string; toolResult?: ToolResultRef | undefined }[] = [];
  open = false;

  constructor(
    private readonly sessions: GeminiInteractions,
    private readonly scheduler: Scheduler,
    private readonly hooks: GeminiLinkHooks,
  ) {}

  get generation(): number {
    return this.input?.providerGen ?? 0;
  }
  get active(): boolean {
    return this.input !== undefined;
  }
  get model(): string {
    return this.input?.model ?? '';
  }

  connect(input: LiveConnect): void {
    this.input = input;
    this.abort = new AbortController();
    this.requestOffer();
    this.heartbeat();
  }
  private requestOffer(): void {
    this.open = false;
    this.negotiating = false;
    this.parts = '';
    this.oversized = false;
    this.hooks.emit({
      type: 'rtc.offer_requested',
      providerGen: this.generation,
      channel: {
        label: 'events',
        connection: ++this.connection,
        mute: `"${geminiProviderKeys.interrupted}"`,
        unmute: `"${geminiProviderKeys.audioStarted}"`,
        farewell: JSON.stringify({ event_type: geminiProviderKeys.cancel }),
      },
    });
  }
  private heartbeat(): void {
    this.cancelHeartbeat = this.scheduler.after(HEARTBEAT_MS, () => {
      this.hooks.emit({ type: 'rtc.command', providerGen: this.generation });
      if (this.input) this.heartbeat();
    });
  }

  async negotiate(offer: string, answerReady?: (sdp: string) => void): Promise<string> {
    const input = this.input;
    if (!input || this.negotiating) throw new Error('WebRTC negotiation unavailable');
    this.negotiating = true;
    const revision = this.revision;
    const current = () => revision === this.revision;
    try {
      validateAudioOffer(offer);
      const id = this.id ?? (await this.create(input, current));
      const answer = await this.sessions.exchange(id, offer, this.abort.signal);
      if (!current()) throw new Error('Stale WebRTC negotiation');
      answerReady?.(answer);
      this.awaitConnection();
      return answer;
    } catch (error) {
      if (current()) this.failed(error);
      throw error;
    } finally {
      if (current()) this.negotiating = false;
    }
  }
  private async create(input: LiveConnect, current: () => boolean): Promise<string> {
    this.startup('provider_request');
    const { id, voice, replaced } = await this.createWithVoice(input, current);
    if (!current()) {
      this.end(id);
      throw new Error('Stale WebRTC negotiation');
    }
    this.id = id;
    this.startup('provider_session_created');
    if (voice && replaced)
      this.hooks.emit({ type: 'voiceReplaced', providerGen: this.generation, voice, replaced });
    return id;
  }
  private async createWithVoice(input: LiveConnect, current: () => boolean) {
    const stale = () => {
      if (!current()) throw new Error('Stale WebRTC negotiation');
    };
    const picked = geminiCallVoice(input.voice, input.language, this.sessions.voices);
    // Without a list to look at, the interaction is requested at once.
    const { voice, replaced } = picked instanceof Promise ? await picked : picked;
    stale();
    const request = (spoken: string | undefined, authorized?: () => void) => {
      const setup = geminiSetup(spoken ? { ...input, voice: spoken } : input);
      return this.sessions.create(setup, this.abort.signal, authorized);
    };
    try {
      const id = await request(voice, () => this.startup('provider_authorized'));
      return { id, voice, replaced };
    } catch (error) {
      if (!(error instanceof LiveConnectionRejected)) throw error;
      const next = await refusedVoice(voice, this.sessions.voices);
      stale();
      if (!next) throw error;
      if (!next.voice)
        throw new LiveConnectionRejected(
          `Google no longer offers the voice ${voice}. Choose another voice in Settings.`,
          { cause: error.cause },
        );
      return { id: await request(next.voice), voice: next.voice, replaced: replaced ?? voice };
    }
  }
  private startup(phase: Extract<LiveEvent, { type: 'rtc.startup' }>['phase']): void {
    this.hooks.emit({ type: 'rtc.startup', phase, providerGen: this.generation });
  }
  private awaitConnection(): void {
    if (this.open) return;
    this.cancelDeadline?.();
    this.cancelDeadline = this.scheduler.after(CONNECT_TIMEOUT_MS, () => {
      if (this.input && !this.open) this.error('transport_error', 'Gemini did not connect');
    });
  }
  private failed(error: unknown): void {
    if (!(error instanceof Error)) return;
    const code =
      error instanceof LiveConnectionRejected ? 'provider_rejected' : 'provider_observation';
    this.error(code, error.message, providerDiagnostic(error.cause));
  }
  error(code: string, message: string = code, detail?: object): void {
    this.hooks.emit({ type: 'error', providerGen: this.generation, code, message, ...detail });
  }

  /** Messages of an earlier peer are dropped, also the parts of an unfinished one. */
  receive(connection: number, data: string, more: boolean): void {
    if (!this.input || connection !== this.connection) return;
    this.parts += data;
    // The rest of a message that grew too large is dropped with it.
    this.oversized ||= this.parts.length > MAX_MESSAGE_CHARS;
    if (this.oversized) this.parts = '';
    if (more) return;
    const message = this.parts;
    this.parts = '';
    if (!this.oversized) this.message(message);
    this.oversized = false;
  }
  private message(data: string): void {
    try {
      const event = object(JSON.parse(data));
      const type = event['event_type'];
      if (type === geminiProviderKeys.connected) this.connected();
      else if (type === geminiProviderKeys.reconnect) this.reconnect();
      else this.hooks.receive(event);
    } catch {
      this.error('invalid_provider_event');
    }
  }
  private connected(): void {
    // Google answers on two channels, and may say this on both.
    if (this.open) return;
    this.open = true;
    this.cancelDeadline?.();
    const held = this.held;
    this.held = [];
    for (const { data, toolResult } of held) this.command(data, toolResult);
    this.hooks.connected();
  }
  /** Google drains this server and keeps the session: a new peer takes over the same one. */
  private reconnect(): void {
    this.send({ event_type: geminiProviderKeys.disconnect });
    this.hooks.emit({ type: 'rtc.disconnected', providerGen: this.generation });
    if (this.input) this.requestOffer();
  }

  private command(data: string, toolResult?: ToolResultRef): void {
    const named = toolResult ? { toolResult } : {};
    this.hooks.emit({ type: 'rtc.command', providerGen: this.generation, data, ...named });
  }
  send(frame: object, toolResult?: ToolResultRef): boolean {
    if (!this.open) return false;
    this.command(JSON.stringify(frame), toolResult);
    return true;
  }
  /** A tool result waits for the next peer instead of getting lost. */
  deliver(frame: object, toolResult?: ToolResultRef): void {
    if (this.send(frame, toolResult) || !this.input) return;
    this.held.push({ data: JSON.stringify(frame), toolResult });
    if (toolResult) this.evidence(toolResult, 'held');
  }
  private evidence(toolResult: ToolResultRef, outcome: 'held' | 'dropped'): void {
    this.hooks.emit({ type: 'toolResultDelivery', ...toolResult, outcome });
  }

  private end(id: string): void {
    this.sessions.end(id, () => {});
  }
  /** Google reported the end itself, so there is nothing left to cancel. */
  forget(): void {
    this.id = undefined;
  }
  close(): void {
    this.revision++;
    this.abort.abort();
    this.cancelHeartbeat?.();
    this.cancelDeadline?.();
    const providerGen = this.generation;
    const active = this.active;
    this.input = undefined;
    this.open = false;
    for (const { toolResult } of this.held) if (toolResult) this.evidence(toolResult, 'dropped');
    this.held = [];
    this.parts = '';
    // The page says the farewell. Without a page only the control connection ends the session.
    if (active) this.hooks.emit({ type: 'rtc.close_requested', providerGen });
    if (this.id) this.end(this.id);
    this.id = undefined;
  }
}
