import { externalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { Event, LiveAdapter, SessionId } from '@ovh/core/contracts';
import { shownArtifact } from './voice-context';

/**
 * A shown text that someone else changed, such as by undo, goes into the context of this
 * conversation's call at once and silently. A new connection gets it with its state brief.
 * A rejected injection is tried again at the next provider event, always with the current
 * revision.
 */
export class VoiceArtifactChanges {
  private unsubscribe: (() => void) | undefined;
  private queued = false;
  private rejected = false;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
    },
  ) {}
  start(): void {
    this.unsubscribe ??= this.options.store.subscribe((event) => this.observe(event));
    this.offer();
  }
  event(): void {
    if (this.unsubscribe && this.rejected) this.offer();
  }
  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.rejected = false;
  }
  private observe(event: Event): void {
    if (event.sessionId !== this.options.sessionId || event.type !== 'record.changed') return;
    const { id } = event.data as { id?: string };
    if (!id?.startsWith('art_') || this.queued) return;
    // The change is published inside the writing transaction. Offer after it.
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.unsubscribe) this.offer();
    });
  }
  private offer(): void {
    const { store, sessionId, live } = this.options;
    this.rejected = false;
    const shown = store.artifacts.current(sessionId);
    // The model knows its own changes.
    if (!shown || shown.data.changedBy.kind === 'model') return;
    const { providerGen } = store.session(sessionId);
    const { revision } = shown.data;
    if (store.voice.holdsArtifact(shown.id, revision, providerGen)) return;
    const context = externalEnvelope(store, sessionId, {
      // Its own source: a later state refresh, which only names the text, must not replace it
      // in a provider queue.
      source: 'artifact',
      kind: 'state',
      id: `${shown.id}_${revision}`,
      time: new Date(store.voice.now()).toISOString(),
      text: JSON.stringify(shownArtifact(store, sessionId, true)),
    });
    try {
      this.rejected = live.inject(context, 'silent') === false;
    } catch {
      this.rejected = true;
    }
    if (!this.rejected) store.voice.artifactInContext(shown.id, revision, providerGen);
  }
}
