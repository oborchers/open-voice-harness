import type { LiveEvent } from '@ovh/core/contracts';

/** Watches captions delivered to this audio client, independently of saved history. */
export class FirstExchange {
  private question = false;
  private earlierResponse: string | undefined;
  private complete = false;

  constructor(private readonly exchanged: () => void) {}

  reset(): void {
    this.question = false;
    this.earlierResponse = undefined;
  }

  observe({ role, text, responseId }: Extract<LiveEvent, { type: 'transcript' }>): void {
    if (this.complete || !text.trim()) return;
    if (role === 'user') this.question = true;
    else if (!this.question) this.earlierResponse = responseId;
    else if (!responseId || responseId !== this.earlierResponse) {
      this.complete = true;
      this.exchanged();
    }
  }
}
