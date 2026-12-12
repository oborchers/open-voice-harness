import type { Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';
import { summaryBridge } from './summary-context';
import { stateUpdates, voiceSnapshot } from './voice-context';

/** Refresh changed execution state or context pressure, without inventing engine events. */
export class VoiceRefresh {
  private generation = -1;
  private pending = false;
  private bridged = false;
  private watermark = -1;
  private state = '';
  private cancel: (() => void) | undefined;
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      profile: RuntimeConfig['profile'];
    },
  ) {}
  event(event: LiveEvent): void {
    if (event.type === 'usage') this.pressure(event.contextUsageRatio);
  }
  pressure(ratio?: number): void {
    if (ratio === undefined) return;
    const generation = this.options.store.snapshot(this.options.id).session.providerGen;
    if (generation !== this.generation) {
      this.generation = generation;
      this.bridged = false;
    }
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1 || this.bridged) return;
    const recovery = this.options.profile.recovery;
    if (ratio >= (recovery?.contextRenewalRatio ?? recovery?.contextRefreshRatio ?? 0.8))
      this.pending = true;
  }
  bridge(): void {
    if (this.options.live.capabilities.contextInjection === 'unsupported') return;
    if (!this.pending || this.bridged) return;
    const { store, id, profile, live } = this.options;
    const brief = summaryBridge(store, id, profile.strings['summary_context'] ?? '');
    if (!brief) return;
    this.pending = false;
    this.bridged = true;
    for (const part of stateUpdates(store, id, brief)) live.inject(part, 'silent');
    store.recordEvent(id, 'context.bridge', {});
  }
  refresh(force = true): void {
    if (this.options.live.capabilities.contextInjection === 'unsupported') return;
    const snapshot = this.options.store.snapshot(this.options.id);
    if (!force && snapshot.watermark === this.watermark) return;
    const state = JSON.stringify(voiceSnapshot(this.options.store, this.options.id));
    this.watermark = snapshot.watermark;
    if (!force && state === this.state) return;
    this.state = state;
    for (const part of stateUpdates(this.options.store, this.options.id))
      this.options.live.inject(part, 'silent');
  }
  start(): void {
    if (this.options.live.capabilities.contextInjection === 'unsupported') return;
    if (this.watermark < 0) {
      this.state = JSON.stringify(voiceSnapshot(this.options.store, this.options.id));
      this.watermark = this.options.store.snapshot(this.options.id).watermark;
    }
    this.cancel?.();
    this.cancel = this.options.scheduler.after(
      (this.options.profile.recovery?.refreshIntervalSeconds ?? 60) * 1000,
      () => {
        this.refresh(false);
        this.start();
      },
    );
  }
  close(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.watermark = -1;
    this.pending = false;
  }
}
