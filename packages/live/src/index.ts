export { GeminiBudget } from './gemini-budget';
export { GeminiLive, geminiLiveCapabilities } from './gemini-live';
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

export { GptLive, gptLiveCapabilities } from './gpt-live';
export { ClientDispatcher } from './client-dispatcher';
export type { ClientDispatcherPorts } from './client-dispatcher';
export { ClientFormation } from './client-formation';
export type { ClientFragment, ClientOrder } from './client-formation';

export class FakeLive implements LiveAdapter {
  readonly capabilities = {
    interruptionSources: [] as ('provider' | 'local')[],
    detectionSettings: [] as (
      'startSensitivity' | 'endSensitivity' | 'prefixPaddingMs' | 'silenceDurationMs'
    )[],
    duplex: 'full',
    protocolRevision: 'ovh.fake.v1',
    toolMode: 'none',
  } as const;
  private generation = 0;
  private connected = false;
  readonly received: ExternalEnvelope[] = [];
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  readonly audio: AudioPacket[] = [];
  readonly progress: PlaybackProgress[] = [];
  history: HistoryItem[] = [];
  connect(input: LiveConnect): void {
    this.generation = input.providerGen;
    this.history = structuredClone(input.history);
    this.connected = true;
    this.listeners.forEach((listener) => listener({ type: 'ready', providerGen: this.generation }));
  }
  inject(envelope: ExternalEnvelope | ProfileText, _mode: InjectionMode): void {
    if (!this.connected) throw new Error('Provider is disconnected');
    if (typeof envelope !== 'string') this.received.push(envelope);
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
export { GptWebRtc, webRtcCapabilities, webRtcSession, webRtcIdleTimeout } from './webrtc';
export { ResponsesSummarizer, summaryInstructions, summaryDefaults } from './summary';
export { FakeSummarizer } from './summary';
export { liveSettingsCatalog } from './settings';
