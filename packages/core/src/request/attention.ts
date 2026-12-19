import type { AttentionSignal, AttentionDelivery } from '../contracts';

/** Readiness signal reads durable task/request state rather than keeping a second queue. */
export class StateAttention implements AttentionSignal {
  private readonly listeners = new Set<(priority: 'now' | 'pause' | 'silent') => void>();
  private delivery: AttentionDelivery | undefined;
  bindDelivery(delivery: AttentionDelivery): void {
    this.delivery = delivery;
  }
  take(priority: 'now' | 'pause' | 'silent') {
    return this.delivery?.take(priority);
  }
  settle(id: string, receipt: import('../contracts').DeliveryReceipt): void {
    this.delivery?.settle(id, receipt);
  }
  constructor(private readonly read: () => { count: number; summary: string }) {}
  ready(priority: 'now' | 'pause' | 'silent'): void {
    this.listeners.forEach((listener) => listener(priority));
  }
  snapshot(): { count: number; summary: string } {
    return this.read();
  }
  subscribe(listener: (priority: 'now' | 'pause' | 'silent') => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
