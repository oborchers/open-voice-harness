import { externalEnvelope, markInboxRead } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { Event, LiveAdapter, LiveEvent, SessionId } from '@ovh/core/contracts';
import { artifactBrief, briefRead } from './voice-context';

/**
 * A text that someone else changed, such as by undo, goes into the context of this
 * conversation's call at once and silently. A new connection gets it with its state brief.
 * A rejected injection is tried again at the next provider event, always with the current
 * revision.
 *
 * A text counts as read once the provider has its wording: a silent injection that it
 * acknowledged or sent, or the state brief of a connection that became ready.
 */
export class VoiceArtifactChanges {
  private unsubscribe: (() => void) | undefined;
  private queued = false;
  private rejected = false;
  /** Changed texts that may still be news to the model, shown or closed. */
  private readonly changed = new Set<string>();
  /** Texts that someone else deleted, which the model has not heard of. */
  private readonly deleted = new Set<string>();
  /** Injected texts, by context ID, that the provider has not confirmed yet. */
  private readonly unconfirmed = new Map<string, ReturnType<typeof briefRead>>();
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
  event(event: LiveEvent): void {
    if (event.type === 'ready') this.briefAccepted();
    if (event.type === 'injectAck') this.confirmed(event.id);
    if (event.type === 'injectSent') for (const id of event.ids) this.confirmed(id);
    if (this.unsubscribe && this.rejected) this.offer();
  }
  private confirmed(context: string): void {
    const { store, sessionId } = this.options;
    markInboxRead(store, sessionId, this.unconfirmed.get(context) ?? []);
    this.unconfirmed.delete(context);
  }
  /** The connection's brief carried the shown text, unless an injection replaced it since. */
  private briefAccepted(): void {
    const { store, sessionId } = this.options;
    const shown = store.artifacts.current(sessionId);
    if (!shown) return;
    const { revision } = shown.data;
    const { providerGen } = store.session(sessionId);
    if (this.unconfirmed.has(`${shown.id}_${revision}`)) return;
    if (store.voice.holdsArtifact(shown.id, revision, providerGen))
      markInboxRead(store, sessionId, briefRead(shown));
  }
  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.rejected = false;
    this.unconfirmed.clear();
  }
  private observe(event: Event): void {
    if (event.sessionId !== this.options.sessionId) return;
    const { id, by } = event.data as { id?: string; by?: string };
    if (event.type === 'artifact.deleted') this.forget(id!, by!);
    else if (event.type === 'record.changed' && id?.startsWith('art_')) this.changed.add(id);
    else return;
    if (this.queued) return;
    // The change is published inside the writing transaction. Offer after it.
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.unsubscribe) this.offer();
    });
  }
  private forget(id: string, by: string): void {
    this.changed.delete(id);
    // A confirmation that arrives later has nothing left to mark as read.
    for (const context of this.unconfirmed.keys())
      if (context.startsWith(`${id}_`)) this.unconfirmed.delete(context);
    if (by !== 'model') this.deleted.add(id);
  }
  private offer(): void {
    this.rejected = false;
    const shown = this.options.store.artifacts.current(this.options.sessionId);
    if (shown) this.changed.add(shown.id);
    for (const id of this.changed)
      if (this.give(id)) this.changed.delete(id);
      else this.rejected = true;
    for (const id of this.deleted)
      if (this.tell(id)) this.deleted.delete(id);
      else this.rejected = true;
  }
  /** False while the provider refuses to hear that a text is gone. */
  private tell(id: string): boolean {
    const { store, sessionId, live } = this.options;
    const context = externalEnvelope(store, sessionId, {
      source: 'artifact',
      kind: 'state',
      id: `${id}_deleted`,
      time: new Date(store.voice.now()).toISOString(),
      text: JSON.stringify({ artifact: { id, state: 'deleted' } }),
    });
    try {
      return live.inject(context, 'silent') !== false;
    } catch {
      return false;
    }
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
    // Registered first: a provider can confirm while it takes the context.
    this.unconfirmed.set(context.id, briefRead(artifact));
    try {
      if (live.inject(context, 'silent') !== false) {
        store.voice.artifactInContext(id, revision, providerGen);
        return true;
      }
    } catch {
      // Tried again like a refusal.
    }
    this.unconfirmed.delete(context.id);
    return false;
  }
}
