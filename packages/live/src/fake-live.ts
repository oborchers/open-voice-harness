import { offlineSdpAnswer } from '@ovh/core/contracts';
import type {
  AudioPacket,
  ExternalEnvelope,
  HistoryItem,
  LiveAdapter,
  LiveConnect,
  InjectionMode,
  ProfileText,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';

export const fakeLiveCapabilities = {
  interruptionSources: [] as ('provider' | 'local')[],
  detectionSettings: [] as NonNullable<LiveAdapter['capabilities']['detectionSettings']>,
  duplex: 'full',
  protocolRevision: 'ovh.fake.v1',
  toolMode: 'none',
} as const;

export class FakeLive implements LiveAdapter {
  readonly capabilities = fakeLiveCapabilities;
  private generation = 0;
  private connected = false;
  readonly received: ExternalEnvelope[] = [];
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  readonly progress: PlaybackProgress[] = [];
  history: HistoryItem[] = [];
  /** A test with a local media peer scripts its own SDP answer. */
  constructor(private readonly answer: string = offlineSdpAnswer) {}
  connect(input: LiveConnect): void {
    this.generation = input.providerGen;
    this.history = structuredClone(input.history);
    this.connected = true;
    this.announce('rtc.offer_requested');
  }
  /** No media peer exists. The call is ready once the browser has its offline answer. */
  negotiate(_offer: string, answerReady?: (sdp: string) => void): Promise<string> {
    answerReady?.(this.answer);
    this.announce('ready');
    return Promise.resolve(this.answer);
  }
  private announce(type: 'ready' | 'rtc.offer_requested'): void {
    this.listeners.forEach((listener) => listener({ type, providerGen: this.generation }));
  }
  inject(envelope: ExternalEnvelope | ProfileText, _mode: InjectionMode): void {
    if (!this.connected) throw new Error('Provider is disconnected');
    if (typeof envelope !== 'string') this.received.push(envelope);
  }
  appendAssistant(_input: ExternalEnvelope | undefined, answer: ExternalEnvelope): boolean {
    this.inject(answer, 'silent');
    return true;
  }
  sendAudio(_frame: AudioPacket): boolean {
    return false;
  }
  subscribe(listener: (event: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  reportPlayed(progress: PlaybackProgress): void {
    this.progress.push(progress);
  }
  submitToolResult(
    _callId: string,
    envelope: ExternalEnvelope,
    providerGen = this.generation,
  ): void {
    if (providerGen !== this.generation) return;
    this.inject(envelope, 'silent');
  }
  accepts(providerGen: number): boolean {
    return this.connected && providerGen === this.generation;
  }
  cancelResponse(): void {
    /* Generation cancellation does not cancel external work. */
  }
  close(): void {
    this.connected = false;
  }
}
