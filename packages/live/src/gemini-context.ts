import type { ExternalEnvelope, InjectionMode, ProfileText, Scheduler } from '@ovh/core/contracts';
import { quoted } from './protocol';

interface Entry {
  input: ExternalEnvelope | ProfileText;
  mode: InjectionMode;
  replyTo?: ExternalEnvelope;
  ownAnswer?: true;
  reply?: ProfileText;
  admit: (() => boolean) | undefined;
}

export function geminiContent(parts: { text: string }[], turnComplete: boolean) {
  return { clientContent: { turns: [{ role: 'user', parts }], turnComplete } };
}

export class GeminiContext {
  private idle = false;
  private speaking = false;
  private userTurn = false;
  private toolsPending = false;
  private revision = 0;
  private queue: Entry[] = [];
  private scheduled: (() => void) | undefined;

  constructor(
    private readonly scheduler: Scheduler,
    private readonly send: (frame: object) => boolean,
    private readonly sent: (ids: string[], mode: InjectionMode) => void,
  ) {}

  get available(): boolean {
    return this.canSpeak && !this.toolsPending;
  }

  get canSpeak(): boolean {
    return this.idle && !this.speaking && !this.userTurn;
  }

  busy(): void {
    this.idle = false;
  }

  activity(speaking: boolean): void {
    this.speaking = speaking;
    if (speaking) this.userInput();
  }

  userInput(): void {
    this.userTurn = true;
    this.busy();
  }

  tools(pending: boolean): void {
    this.toolsPending = pending;
    if (!pending) this.schedule();
  }

  boundary(interrupted = false): void {
    if (this.speaking || (interrupted && this.userTurn)) return;
    this.userTurn = false;
    this.idle = true;
    this.schedule();
  }

  inject(input: Entry['input'], mode: InjectionMode, admit?: () => boolean): void {
    this.queue.push({ input, mode, admit });
    if (typeof input !== 'string' && input.kind === 'state' && input.source === 'runtime')
      this.queue = this.queue.filter(
        (entry) =>
          entry.input === input ||
          typeof entry.input === 'string' ||
          entry.input.kind !== 'state' ||
          entry.input.source !== 'runtime',
      );
    this.schedule();
  }

  appendAssistant(
    input: ExternalEnvelope | undefined,
    answer: ExternalEnvelope,
    reply?: ProfileText,
  ): void {
    this.queue.push({
      input: answer,
      ownAnswer: true,
      ...(input ? { replyTo: input } : {}),
      ...(reply ? { reply } : {}),
      mode: reply ? 'spoken' : 'silent',
      admit: undefined,
    });
    this.schedule();
  }

  close(): void {
    this.revision++;
    this.scheduled?.();
    this.scheduled = undefined;
    this.queue = [];
    this.idle = this.speaking = this.userTurn = this.toolsPending = false;
  }

  private schedule(): void {
    if (!this.available || this.scheduled || !this.queue.length) return;
    this.scheduled = this.scheduler.after(0, () => {
      this.scheduled = undefined;
      this.flush();
    });
  }

  private flush(): void {
    if (!this.available || !this.queue.length) return;
    const queued = this.queue;
    this.queue = [];
    const entries = queued.filter(({ admit }) => admit?.() !== false);
    if (!entries.length) return;
    const spoken = entries.some(({ mode }) => mode === 'spoken');
    const turns: { role: 'user' | 'model'; parts: { text: string }[] }[] = [];
    const add = (role: 'user' | 'model', text: string) => {
      const previous = turns.at(-1);
      if (previous?.role === role) previous.parts.push({ text });
      else turns.push({ role, parts: [{ text }] });
    };
    for (const { input, replyTo, reply, ownAnswer } of entries) {
      if (ownAnswer && typeof input !== 'string') {
        if (replyTo) add('user', quoted(replyTo));
        add('model', input.text);
        if (reply) add('user', reply);
      } else add('user', typeof input === 'string' ? input : quoted(input));
    }
    const ids = entries.flatMap(({ input }) => (typeof input === 'string' ? [] : [input.id]));
    const revision = this.revision;
    if (spoken) this.busy();
    const accepted = this.send({ clientContent: { turns, turnComplete: spoken } });
    if (revision !== this.revision) return;
    if (accepted) this.sent(ids, spoken ? 'spoken' : 'silent');
    else {
      this.queue.unshift(...entries);
      this.idle = true;
    }
  }
}
