import { askMessageForRequest, parseMessageData, profileText } from '@ovh/core';
import { voiceTurnRecovery } from './voice-turn-recovery';
import type { Store } from '@ovh/core';
import type {
  Event,
  JsonValue,
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';

function object(value: JsonValue | undefined): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** A reminder is not an answer, approval, delivery receipt or promise detector. */
export class VoiceAnswerFollowup {
  private cancel: (() => void) | undefined;
  private unsubscribe: (() => void) | undefined;
  private generation = -1;
  private readonly handled = new Set<string>();
  private pending: string[] = [];
  private due = false;
  private output = false;
  private playback = false;
  private playbackExpiry: (() => void) | undefined;
  private userTurn = false;
  private userTranscriptAt = '';
  private userProviderEventId: string | null = null;
  private recoveryTurn: number | undefined;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      profile: RuntimeConfig['profile'];
    },
    private readonly holdAttention: () => boolean,
  ) {}

  private questions(): string[] {
    const { store, sessionId } = this.options;
    return store.openRequests(sessionId).flatMap((request) => {
      const messageId = askMessageForRequest(store, request);
      if (!messageId) return [];
      const details = parseMessageData(store.record(messageId)!.data);
      const accepted = store
        .deliveryAttempts(sessionId, messageId)
        .some(
          ({ state, data }) =>
            !data.beforeResume &&
            (data.accepted === true || state === 'context_accepted' || state === 'heard'),
        );
      return !accepted ||
        details.deferred ||
        (details.expiresAt && Date.parse(details.expiresAt) <= store.voice.now())
        ? []
        : [messageId];
    });
  }
  event(event: LiveEvent): void {
    if (event.providerGen !== this.generation) {
      this.close();
      this.handled.clear();
      this.generation = event.providerGen;
    }
    this.unsubscribe ??= this.options.store.subscribe((observed) => this.observe(observed));
    if (event.type === 'outputStarted') this.output = true;
    if (event.type === 'outputEnded' || event.type === 'outputInterrupted') this.output = false;
    if (event.type === 'outputEnded') this.flush();
    if (
      event.type === 'outputStarted' ||
      (event.type === 'transcript' && event.role === 'assistant')
    )
      this.userTurn = false;
    if (event.type === 'transcript' && event.role === 'user' && event.text.trim()) this.arm(event);
  }
  private arm(event: Extract<LiveEvent, { type: 'transcript' }>): void {
    const { live, profile, scheduler, store, sessionId } = this.options;
    const turn = voiceTurnRecovery(store, sessionId).user(event, { includeAnswered: true });
    if (turn === undefined) return;
    if (turn !== this.recoveryTurn) this.userTurn = false;
    this.recoveryTurn = turn;
    this.playback = false;
    this.playbackExpiry?.();
    this.playbackExpiry = undefined;
    this.userTranscriptAt = new Date(store.voice.now()).toISOString();
    this.userProviderEventId = event.providerEventId ?? null;
    if (
      !profile.strings['answer_followup_instructions'] ||
      live.capabilities.contextInjection === 'unsupported'
    )
      return;
    if (!this.userTurn) this.pending = this.questions().filter((id) => !this.handled.has(id));
    this.userTurn = true;
    this.cancel?.();
    this.due = false;
    if (!this.pending.length) return;
    this.cancel = scheduler.after(5000, () => {
      this.due = true;
      this.flush();
    });
  }
  private observe(event: Event): void {
    if (event.sessionId !== this.options.sessionId) return;
    const data = object(event.data);
    if (event.type === 'playback.media_output' && data['providerGen'] === this.generation) {
      this.playback = data['playing'] === true;
      this.playbackExpiry?.();
      this.playbackExpiry = this.playback
        ? this.options.scheduler.after(20000, () => {
            this.playback = false;
            this.playbackExpiry = undefined;
            this.flush();
          })
        : undefined;
      if (!this.playback) this.flush();
    }
    const name = data['name'];
    if (event.type !== 'tool.requested' || (name !== 'answer' && name !== 'message_defer')) return;
    const input = object(data['input']);
    const id = name === 'answer' ? input['id'] : input['msg_id'];
    const removed = this.pending.filter(
      (candidate) => candidate === id || (id === null && data['name'] === 'message_defer'),
    );
    for (const candidate of removed) this.handled.add(candidate);
    this.pending = this.pending.filter((candidate) => !removed.includes(candidate));
    if (!this.pending.length) this.clear();
  }
  private flush(): void {
    const { store, sessionId, live, profile } = this.options;
    if (store.session(sessionId).providerGen !== this.generation) return this.close();
    if (
      !this.due ||
      this.output ||
      this.playback ||
      live.immediateWork ||
      store.toolCallQueries.hasLiveCalls(sessionId)
    )
      return;
    const remaining = this.questions().filter((id) => this.pending.includes(id));
    this.clear();
    this.userTurn = false;
    if (!remaining.length || this.holdAttention()) return;
    if (
      this.recoveryTurn === undefined ||
      !voiceTurnRecovery(store, sessionId).claim(this.recoveryTurn)
    )
      return;
    for (const id of remaining) this.handled.add(id);
    const accepted = live.inject(
      profileText(
        profile.strings['answer_followup_instructions']!.replaceAll(
          '{messageIds}',
          JSON.stringify(remaining),
        ),
      ),
      'spoken',
    );
    store.recordEvent(sessionId, 'live.answer_followup', {
      messageIds: remaining,
      providerGen: this.generation,
      userTranscriptAt: this.userTranscriptAt,
      userProviderEventId: this.userProviderEventId,
      accepted: accepted !== false,
      providerAcceptance: 'unknown',
    });
  }
  private clear(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.pending = [];
    this.due = false;
  }
  close(): void {
    this.playbackExpiry?.();
    this.playbackExpiry = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.clear();
    this.output = this.playback = this.userTurn = false;
    this.recoveryTurn = undefined;
  }
}
