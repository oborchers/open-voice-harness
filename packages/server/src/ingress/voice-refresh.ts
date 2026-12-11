import type { Store } from '@ovh/core';
import type { LiveAdapter, RuntimeConfig, Scheduler, SessionId } from '@ovh/core/contracts';
import { summaryBrief } from './summary-context';
import { stateUpdates, voiceSnapshot } from './voice-context';

/** Refresh changed execution state or context pressure, without inventing engine events. */
export class VoiceRefresh {
  private high = false;
  private summaryVersion = '';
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
  pressure(ratio?: number): void {
    if (ratio === undefined) return;
    const high = ratio >= (this.options.profile.recovery?.contextRefreshRatio ?? 0.9);
    if (high) {
      if (!this.high) this.refresh();
      this.summary();
    }
    this.high = high;
  }
  private summary(): void {
    const { store, id, profile, live } = this.options;
    const version = String(store.conversation.read(id).through);
    if (version === this.summaryVersion) return;
    const brief = summaryBrief(store, id, profile.strings['summary_context'] ?? '', true);
    if (!brief) return;
    this.summaryVersion = version;
    for (const part of stateUpdates(store, id, brief)) live.inject(part, 'silent');
  }
  refresh(force = true): void {
    const snapshot = this.options.store.snapshot(this.options.id);
    if (!force && snapshot.watermark === this.watermark) return;
    const state = JSON.stringify(voiceSnapshot(this.options.store, this.options.id));
    this.watermark = snapshot.watermark;
    if (!force && state === this.state) return;
    this.state = state;
    for (const part of stateUpdates(this.options.store, this.options.id))
      this.options.live.inject(part, 'silent');
  }
  restored(): void {
    this.summaryVersion = String(this.options.store.conversation.read(this.options.id).through);
  }
  start(): void {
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
    this.high = false;
  }
}
