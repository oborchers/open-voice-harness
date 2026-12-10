import type {
  ExternalEnvelope,
  HistoryItem,
  LiveAdapter,
  LiveConnect,
  InjectionMode,
} from '@ovh/core/contracts';

export class FakeLive implements LiveAdapter {
  readonly capabilities = {
    duplex: 'full',
    protocolRevision: 'ovh.fake.v1',
    toolMode: 'none',
  } as const;
  private generation = 0;
  private connected = false;
  readonly received: ExternalEnvelope[] = [];
  history: HistoryItem[] = [];
  connect(input: LiveConnect): void {
    this.generation = input.providerGen;
    this.history = structuredClone(input.history);
    this.connected = true;
  }
  inject(envelope: ExternalEnvelope, _mode: InjectionMode): void {
    if (!this.connected) throw new Error('Provider is disconnected');
    this.received.push(envelope);
  }
  submitToolResult(_callId: string, envelope: ExternalEnvelope): void {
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
