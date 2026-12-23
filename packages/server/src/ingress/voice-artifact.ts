import { externalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { Event, LiveAdapter, SessionId } from '@ovh/core/contracts';
import { artifactBrief } from './voice-context';

/**
 * A text that someone else changed, such as by undo, goes into the context of this
 * conversation's call at once and silently. A new connection gets it with its state brief.
 * A rejected injection is tried again at the next provider event, always with the current
 * revision.
 */
export class VoiceArtifactChanges {
  private unsubscribe: (() => void) | undefined;
  private queued = false;
  private rejected = false;
  /** Changed texts that may still be news to the model, shown or closed. */
  private readonly changed = new Set<string>();
  private readonly created: string;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
    },
  ) {
    this.created = new Date(options.store.voice.now()).toISOString();
  }
  start(): void {
    this.unsubscribe ??= this.options.store.subscribe((event) => this.observe(event));
    this.recall();
    this.offer();
  }
  /** A text written while the provider connection was renewed, even one that stayed closed. */
  private recall(): void {
    const { store, sessionId } = this.options;
    const since = store.voice.transcriptStart(sessionId)?.time ?? this.created;
    for (const { id } of store.artifacts.writtenSince(sessionId, since)) this.changed.add(id);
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
    if (!id?.startsWith('art_')) return;
    this.changed.add(id);
    if (this.queued) return;
    // The change is published inside the writing transaction. Offer after it.
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.unsubscribe) this.offer();
    });
  }
  private offer(): void {
    this.rejected = false;
    const shown = this.options.store.artifacts.current(this.options.sessionId);
    if (shown) this.changed.add(shown.id);
    for (const id of this.changed)
      if (this.give(id)) this.changed.delete(id);
      else this.rejected = true;
  }
  /** False while the provider refuses a change that the model has not seen. */
  private give(id: string): boolean {
    const { store, sessionId, live } = this.options;
    const artifact = store.artifacts.get(sessionId, id);
    // The model knows its own changes.
    if (!artifact || artifact.data.changedBy.kind === 'model') return true;
    const { providerGen } = store.session(sessionId);
    const { revision } = artifact.data;
    if (store.voice.holdsArtifact(id, revision, providerGen)) return true;
    const closed = artifact.state === 'closed' ? { state: artifact.state } : {};
    const context = externalEnvelope(store, sessionId, {
      // Its own source: a later state refresh, which only names the text, must not replace it
      // in a provider queue.
      source: 'artifact',
      kind: 'state',
      id: `${id}_${revision}`,
      time: new Date(store.voice.now()).toISOString(),
      text: JSON.stringify({ artifact: { ...artifactBrief(artifact, true), ...closed } }),
    });
    try {
      if (live.inject(context, 'silent') === false) return false;
    } catch {
      return false;
    }
    store.voice.artifactInContext(id, revision, providerGen);
    return true;
  }
}
