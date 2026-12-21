import type { Store } from '@ovh/core';
import { contextBridgeRatio } from '@ovh/core/contracts';
import type {
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';
import { VoiceAnswerFollowup } from './voice-answer-followup';
import { VoiceTaskResults } from './voice-task-results';
import { summaryBrief } from './summary-context';
import { resumeLine, voiceContext, voiceSnapshot } from './voice-context';

interface RejectedContext {
  text: string;
  ratio: number | undefined;
}

/** Refresh changed execution state or context pressure, without inventing engine events. */
export class VoiceRefresh {
  private readonly answers: VoiceAnswerFollowup;
  private readonly results: VoiceTaskResults;
  private generation = -1;
  private pending = false;
  private ratio: number | undefined;
  private rejectedBridge: RejectedContext | undefined;
  private rejectedState: RejectedContext | undefined;
  private bridged = false;
  private watermark = -1;
  private state = '';
  private cancel: (() => void) | undefined;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      profile: RuntimeConfig['profile'];
    },
    private readonly holdAttention: () => boolean,
  ) {
    this.answers = new VoiceAnswerFollowup(options, holdAttention);
    this.results = new VoiceTaskResults(options, holdAttention);
  }
  event(event: LiveEvent): void {
    this.answers.event(event);
    this.results.event();
    if (event.type === 'usage') this.pressure(event.contextUsageRatio);
    if (
      event.type === 'outputEnded' &&
      this.options.live.capabilities.contextInjection === 'unacknowledged'
    )
      this.refresh(false);
  }
  pressure(ratio?: number): void {
    if (ratio === undefined || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) return;
    this.ratio = ratio;
    const generation = this.options.store.session(this.options.sessionId).providerGen;
    if (generation !== this.generation) {
      this.generation = generation;
      this.bridged = false;
    }
    const threshold = contextBridgeRatio(this.options.profile.recovery?.contextRenewalRatio);
    if (!this.bridged && ratio >= threshold) this.pending = true;
  }
  private retry(rejected: RejectedContext | undefined, text: string): boolean {
    return (
      rejected === undefined ||
      rejected.text !== text ||
      (this.ratio !== undefined && (rejected.ratio === undefined || this.ratio < rejected.ratio))
    );
  }
  reentry(line: string | undefined, gap: number): string | undefined {
    if (!line || this.holdAttention()) return;
    this.refresh();
    const { live, store, sessionId: id } = this.options;
    if (live.capabilities.contextInjection === 'unsupported') return line;
    live.inject(resumeLine(store, id, line, gap), 'spoken');
  }
  bridge(): void {
    if (this.holdAttention()) return;
    if (
      this.options.live.capabilities.contextInjection === 'unsupported' ||
      this.options.live.capabilities.autoRollover === 'unsupported'
    )
      return;
    if (!this.pending || this.bridged) return;
    const { store, sessionId: id, profile, live } = this.options;
    const brief = summaryBrief(store, id, profile.strings['summary_context'] ?? '');
    if (!brief || !this.retry(this.rejectedBridge, brief.text)) return;
    if (live.inject(brief, 'silent') === false) {
      this.rejectedBridge = { text: brief.text, ratio: this.ratio };
      return;
    }
    this.rejectedBridge = undefined;
    this.pending = false;
    this.bridged = true;
    store.recordEvent(id, 'context.bridge', {
      ...(live.capabilities.contextInjection === 'unacknowledged' ? { queued: true } : {}),
    });
  }
  refresh(force = true): void {
    if (this.holdAttention()) return;
    if (this.options.live.capabilities.contextInjection === 'unsupported') return;
    const snapshot = this.options.store.snapshot(this.options.sessionId);
    if (!force && snapshot.watermark === this.watermark) return;
    const state = JSON.stringify(voiceSnapshot(this.options.store, this.options.sessionId));
    if (!force && state === this.state) {
      this.watermark = snapshot.watermark;
      return;
    }
    if (!this.retry(this.rejectedState, state)) return;
    const delivered = this.options.live.inject(
      voiceContext(this.options.store, this.options.sessionId),
      'silent',
    );
    if (delivered === false) {
      this.rejectedState = { text: state, ratio: this.ratio };
      return;
    }
    this.rejectedState = undefined;
    this.watermark = snapshot.watermark;
    this.state = state;
  }
  start(): void {
    if (this.options.live.capabilities.contextInjection === 'unsupported') return;
    this.results.start();
    if (this.watermark < 0) {
      this.state = JSON.stringify(voiceSnapshot(this.options.store, this.options.sessionId));
      this.watermark = this.options.store.snapshot(this.options.sessionId).watermark;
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
    this.answers.close();
    this.results.close();
    this.cancel?.();
    this.cancel = undefined;
    this.watermark = -1;
    this.pending = false;
    this.ratio = undefined;
    this.rejectedBridge = this.rejectedState = undefined;
  }
}
