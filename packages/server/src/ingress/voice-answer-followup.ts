import { askMessageForRequest, parseMessageData, profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';

/** A reminder is not an answer, approval, delivery receipt or promise detector. */
export class VoiceAnswerFollowup {
  private cancel: (() => void) | undefined;
  private unsubscribe: (() => void) | undefined;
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
      return details.deferred ||
        (details.expiresAt && Date.parse(details.expiresAt) <= store.voice.now())
        ? []
        : [messageId];
    });
  }
  event(event: LiveEvent): void {
    const { live, profile, store, sessionId, scheduler } = this.options;
    if (event.type !== 'transcript' || event.role !== 'user' || !event.text.trim()) return;
    this.close();
    const instruction = profile.strings['answer_followup_instructions'];
    if (!instruction || live.capabilities.contextInjection === 'unsupported') return;
    const questions = this.questions();
    if (!questions.length) return;
    const generation = event.providerGen;
    this.unsubscribe = store.subscribe((observed) => {
      if (observed.sessionId !== sessionId || observed.type !== 'tool.requested') return;
      const name =
        observed.data && typeof observed.data === 'object' && !Array.isArray(observed.data)
          ? observed.data['name']
          : undefined;
      if (name === 'ask_answer' || name === 'message_defer') this.close();
    });
    this.cancel = scheduler.after(5000, () => {
      this.close();
      if (
        store.session(sessionId).providerGen !== generation ||
        this.holdAttention() ||
        store.voice.hasLiveCalls(sessionId)
      )
        return;
      const remaining = this.questions().filter((id) => questions.includes(id));
      if (!remaining.length) return;
      const accepted = live.inject(
        profileText(instruction.replaceAll('{messageIds}', JSON.stringify(remaining))),
        'spoken',
      );
      store.recordEvent(sessionId, 'live.answer_followup', {
        messageIds: remaining,
        providerGen: generation,
        accepted: accepted !== false,
        providerAcceptance: 'unknown',
      });
    });
  }
  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.cancel?.();
    this.cancel = undefined;
  }
}
