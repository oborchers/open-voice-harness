import type { LiveEvent } from '@ovh/core/contracts';

type Fragment = Extract<LiveEvent, { type: 'transcript' }>;

/** Fold only an exact requested readback. Raw Live observations remain in the event log. */
export class TypedReplyEcho {
  private expected = '';
  private generation = 0;
  private fragments: Fragment[] = [];
  private position = 0;

  expect(text: string, generation: number): Fragment[] {
    const previous = this.clear();
    this.expected = text;
    this.generation = generation;
    return previous;
  }
  clear(): Fragment[] {
    const fragments = this.fragments;
    this.expected = '';
    this.fragments = [];
    this.position = 0;
    return fragments;
  }
  transcript(event: Fragment): Fragment[] {
    if (!this.expected) return [event];
    if (event.role !== 'assistant' || event.providerGen !== this.generation)
      return [...this.clear(), event];
    const remaining = this.expected.slice(this.position);
    if (!remaining.startsWith(event.text)) return [...this.clear(), event];
    this.fragments.push(event);
    this.position += event.text.length;
    if (this.position === this.expected.length) this.clear();
    return [];
  }
}
