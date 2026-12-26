import type { LiveEvent } from '@ovh/core/contracts';
import { geminiObserved } from './gemini-events';
import { text } from './protocol';

/** Which answer the model is giving, and which input each transcript belongs to. */
export class GeminiOutput {
  private turn = 0;
  private speaking = false;
  private answered = false;
  private readonly sources = new Map<string, 'user' | 'assistant'>();

  constructor(private readonly emit: (event: LiveEvent) => void) {}

  get responseId(): string {
    return `gemini_${this.generation}_${this.turn}`;
  }
  private generation = 0;

  open(providerGen: number): void {
    this.generation = providerGen;
    this.turn = 0;
    this.speaking = this.answered = false;
    this.sources.clear();
  }

  started(): void {
    this.answered = true;
    if (this.speaking) return;
    this.speaking = true;
    this.emit(geminiObserved('outputStarted', this.generation));
  }

  interrupted(): void {
    this.speaking = false;
    this.emit(geminiObserved('outputInterrupted', this.generation));
    this.next();
  }

  ended(): void {
    if (this.speaking) {
      this.speaking = false;
      this.emit(geminiObserved('outputEnded', this.generation));
    }
    this.next();
  }

  private next(): void {
    if (this.answered) this.turn++;
    this.answered = false;
  }

  source(event: Record<string, unknown>): 'user' | 'assistant' {
    const role = event['source'] === 'user' ? 'user' : 'assistant';
    this.sources.set(text(event['transcript_id']), role);
    return role;
  }

  transcript(event: Record<string, unknown>): void {
    const id = text(event['transcript_id']);
    const role = this.sources.get(id) ?? 'assistant';
    const delta = text(event['text']);
    if (role === 'user') this.emit(geminiObserved('userActivity', this.generation));
    if (!delta || event['transcription_type'] === 'interim') return;
    if (role === 'assistant') this.answered = true;
    this.emit({
      type: 'transcript',
      providerGen: this.generation,
      role,
      text: delta,
      ...(role === 'assistant'
        ? { responseId: this.responseId }
        : { inputId: `gemini_${this.generation}_${id}_in` }),
    });
  }
}
