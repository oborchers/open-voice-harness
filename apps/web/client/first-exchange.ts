import type { LiveEvent } from '@ovh/core/contracts';

type Caption = Extract<LiveEvent, { type: 'transcript' }>;

/** Watches captions delivered to this audio client, independently of saved history. */
export class FirstExchange {
  private question: Caption | undefined;
  private earlierResponse: string | undefined;
  private complete = false;

  constructor(private readonly exchanged: () => void) {}

  reset(): void {
    this.question = undefined;
    this.earlierResponse = undefined;
  }

  observe(caption: Caption): void {
    const { role, text, responseId, providerTiming } = caption;
    if (this.complete || !text.trim()) return;
    if (role === 'user') {
      this.question = caption;
      return;
    }
    if (!this.question) {
      this.earlierResponse = responseId;
      return;
    }
    if (responseId && responseId === this.earlierResponse) return;
    // GPT-Live can deliver earlier fragments after the input caption, without a response ID.
    const questionStart = this.question.providerTiming?.startMs;
    if (providerTiming && questionStart !== undefined && providerTiming.endMs <= questionStart)
      return;
    this.complete = true;
    this.exchanged();
  }
}
