import { profileText, type Store } from '@ovh/core';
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
import { VoiceArtifactChanges } from './voice-artifact';
import { summaryBrief } from './summary-context';
import { resumeLine, voiceContext, voiceSnapshot } from './voice-context';

interface RejectedContext {
  text: string;
  ratio: number | undefined;
}

/** Reports each unreachable MCP server that answers again. Returns the unsubscribe. */
export type ServerWatch = (returned: (server: string) => void) => () => void;

/** Refresh changed execution state or context pressure, without inventing engine events. */
export class VoiceRefresh {
  private readonly answers: VoiceAnswerFollowup;
  private readonly results: VoiceTaskResults;
  private readonly artifacts: VoiceArtifactChanges;
  private generation = -1;
  private pending = false;
  private ratio: number | undefined;
  private rejectedBridge: RejectedContext | undefined;
  private rejectedState: RejectedContext | undefined;
  private bridged = false;
  private watermark = -1;
  private state = '';
  private cancel: (() => void) | undefined;
  private unwatch: (() => void) | undefined;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      profile: RuntimeConfig['profile'];
      watchServers?: ServerWatch | undefined;
    },
    private readonly holdAttention: () => boolean,
  ) {
    this.answers = new VoiceAnswerFollowup(options, holdAttention);
    this.results = new VoiceTaskResults(options);
    this.artifacts = new VoiceArtifactChanges(options);
  }
  event(event: LiveEvent): void {
    this.answers.event(event);
    this.results.event();
    this.artifacts.event(event);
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
  /** Asks the model to go on after a lost connection. False when nothing took the request. */
  resume(line: string, gap: number, admit: () => boolean): boolean {
    const { live, store, sessionId: id } = this.options;
    if (this.holdAttention() || live.capabilities.contextInjection === 'unsupported') return false;
    this.refresh();
    return live.inject(resumeLine(store, id, line, gap), 'spoken', admit) !== false;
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
    this.artifacts.start();
    this.unwatch ??= this.options.watchServers?.((server) => this.returned(server));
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
  /** Silent context only: no announcement and no model turn of its own. */
  private returned(server: string): void {
    const text = this.options.profile.strings['mcp_server_returned'];
    if (!text) return;
    try {
      this.options.live.inject(profileText(text.replaceAll('{server}', server)), 'silent');
    } catch {
      // A provider that is reconnecting learns it from the next call to the server.
    }
  }
  close(): void {
    this.unwatch?.();
    this.unwatch = undefined;
    this.answers.close();
    this.results.close();
    this.artifacts.close();
    this.cancel?.();
    this.cancel = undefined;
    this.watermark = -1;
    this.pending = false;
    this.ratio = undefined;
    this.rejectedBridge = this.rejectedState = undefined;
  }
}
