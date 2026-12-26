import { externalEnvelope, type Store } from '@ovh/core';
import type { AudioKey, Event, LiveAdapter, SessionId } from '@ovh/core/contracts';

type Key = 'microphone' | 'sound';

const notes: Record<Key, string> = {
  microphone: "The caller's microphone is on again: you hear them.",
  sound: 'Your voice is on again: the caller hears you.',
};

/**
 * The model turned the caller's microphone or its own voice off, and the caller turned it on again
 * with the button. The model hears of that silently, before the caller's next words. Without it,
 * it goes on believing what it did itself. A key that the model never touched is no news to it.
 */
export class VoiceKeys {
  /** What the model did to the microphone: asked the browser, or the browser turned it off. */
  private microphone: 'asked' | 'off' | undefined;
  private soundOff = false;
  /** Turned on again and not yet taken by the provider. */
  private readonly pending = new Set<Key>();
  private readonly unsubscribe: () => void;

  constructor(private readonly options: { store: Store; sessionId: SessionId; live: LiveAdapter }) {
    this.unsubscribe = options.store.subscribe((event) => this.observe(event));
  }

  /** A call key that the model itself pressed, so it knows what is off. */
  pressed(action: AudioKey['action']): void {
    const key: Key = action === 'microphone_off' ? 'microphone' : 'sound';
    this.pending.delete(key);
    if (action === 'microphone_off') this.microphone = 'asked';
    else this.soundOff = action === 'sound_off';
  }

  private observe(event: Event): void {
    if (event.sessionId !== this.options.sessionId) return;
    if (event.type === 'microphone.state') {
      const { state } = event.data as { state: string };
      // Only "on" after the browser turned it off: an earlier report may still be on its way.
      if (state !== 'on') this.microphone &&= 'off';
      else if (this.microphone === 'off') {
        this.microphone = undefined;
        this.tell('microphone');
      }
    } else if (event.type === 'playback.sound' && this.soundOff) {
      if ((event.data as { off: boolean }).off) return;
      this.soundOff = false;
      this.tell('sound');
    }
  }

  private tell(key: Key): void {
    this.pending.add(key);
    // The report is published inside the writing transaction. Tell after it.
    queueMicrotask(() => this.flush());
  }

  /** Also for a new provider connection, when the last one could not take the news. */
  flush(): void {
    for (const key of this.pending) if (this.give(key)) this.pending.delete(key);
  }

  private give(key: Key): boolean {
    const { store, sessionId, live } = this.options;
    const now = store.voice.now();
    const context = externalEnvelope(store, sessionId, {
      source: 'call',
      kind: 'state',
      id: `call_${key}_on_${now}`,
      time: new Date(now).toISOString(),
      text: JSON.stringify({ call: { [key]: 'on', note: notes[key] } }),
    });
    try {
      // Silent: it never asks for an answer.
      return live.inject(context, 'silent') !== false;
    } catch {
      return false;
    }
  }

  /** The call is over, and a new one starts with both on. */
  reset(): void {
    this.microphone = undefined;
    this.soundOff = false;
    this.pending.clear();
  }

  close(): void {
    this.reset();
    this.unsubscribe();
  }
}
