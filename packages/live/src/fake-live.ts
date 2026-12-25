import type {
  ExternalEnvelope,
  HistoryItem,
  LiveAdapter,
  LiveConnect,
  InjectionMode,
  ProfileText,
  AudioPacket,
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
  readonly audio: AudioPacket[] = [];
  readonly progress: PlaybackProgress[] = [];
  history: HistoryItem[] = [];
  declare negotiate?: NonNullable<LiveAdapter['negotiate']>;
  /** With a scripted SDP answer the adapter takes the WebRTC path and is ready once negotiated. */
  constructor(answer?: string) {
    if (answer === undefined) return;
    this.negotiate = (_offer, answerReady) => {
      answerReady?.(answer);
      this.listeners.forEach((listener) =>
        listener({ type: 'ready', providerGen: this.generation }),
      );
      return Promise.resolve(answer);
    };
  }
  connect(input: LiveConnect): void {
    this.generation = input.providerGen;
    this.history = structuredClone(input.history);
    this.connected = true;
    const type = this.negotiate ? 'rtc.offer_requested' : 'ready';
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
  sendAudio(frame: AudioPacket): boolean {
    if (!this.accepts(frame.header.providerGen)) return false;
    this.audio.push(frame);
    return true;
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
