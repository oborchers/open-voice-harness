import { GeminiLive } from '@ovh/live';
import type { ExternalEnvelope, LiveEvent, ProfileText } from '@ovh/core/contracts';
import type { InjectionMode } from '@ovh/core/contracts';
import { geminiPorts, google } from './gemini-fixture';
import type { virtualTime } from './time';

/**
 * The real Gemini adapter against a stand-in for Google: the media connection comes up on the
 * phone's side, and Google reports it over the forwarded data channel a moment later.
 */
export class ScriptedGemini extends GeminiLive {
  readonly injected: {
    text: string;
    mode: InjectionMode;
    audible: boolean;
    /** Whether a provider that queued it may still send it. */
    admit: (() => boolean) | undefined;
  }[] = [];
  audible: () => boolean = () => false;
  /** What the page passed on to Google, over all connections. */
  readonly sent: Record<string, unknown>[] = [];
  readonly ports: ReturnType<typeof geminiPorts>;
  private connection = 0;
  private turn = 0;
  private readonly time: ReturnType<typeof virtualTime>;

  constructor(time: ReturnType<typeof virtualTime>) {
    const ports = geminiPorts(time);
    super(ports.sessions, time.scheduler);
    this.ports = ports;
    this.time = time;
  }
  override subscribe(listener: (event: LiveEvent) => void): () => void {
    return super.subscribe((event) => {
      if (event.type === 'rtc.offer_requested') this.connection = event.channel!.connection;
      if (event.type === 'rtc.command' && event.data !== undefined)
        this.sent.push(JSON.parse(event.data) as Record<string, unknown>);
      listener(event);
    });
  }
  override async negotiate(offer: string, ready?: (sdp: string) => void): Promise<string> {
    const answer = await super.negotiate(offer, ready);
    const connection = this.connection;
    this.time.scheduler.after(100, () => this.fromGoogle(google.connected, connection));
    return answer;
  }
  override inject(
    envelope: ExternalEnvelope | ProfileText,
    mode: InjectionMode,
    admit?: () => boolean,
  ): void {
    super.inject(envelope, mode, admit);
    const text = typeof envelope === 'string' ? envelope : envelope.text;
    this.injected.push({ text, mode, audible: this.audible(), admit });
  }
  /** Google ends the interaction of a media connection that it lost. */
  hangUp(): void {
    this.fromGoogle(google.cancelled);
  }
  say(role: 'user' | 'assistant', text: string): void {
    const stream = `tr_${++this.turn}`;
    this.fromGoogle(google.transcriptStart(stream, role === 'user' ? 'user' : 'model'));
    this.fromGoogle(google.delta(stream, text));
  }
  fromGoogle(value: object, connection = this.connection): void {
    this.providerEvent(connection, JSON.stringify(value), false);
  }
}
