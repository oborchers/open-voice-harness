import type { ExternalEnvelope, InjectionMode, ProfileText, Scheduler } from '@ovh/core/contracts';
import type { GeminiInput } from './generated/provider-contracts';
import { quoted } from './protocol';

// Without a word from the page, the ready tone counts as heard after this long.
const READY_TONE_MS = 4000;

interface Entry {
  input: ExternalEnvelope | ProfileText;
  mode: InjectionMode;
  replyTo?: ExternalEnvelope;
  ownAnswer?: true;
  reply?: ProfileText;
  admit: (() => boolean) | undefined;
}

/** Without a mode the input is a turn of its own. `queue` waits for the current answer. */
export function geminiInput(texts: string[], mode?: GeminiInput['mode']): GeminiInput {
  return {
    event_type: 'input',
    content: texts.map((text) => ({ type: 'text', text })),
    ...(mode ? { mode } : {}),
  };
}

export class GeminiContext {
  private idle = false;
  private speaking = false;
  private userTurn = false;
  private toolsPending = false;
  private heard = false;
  private cancelTone: (() => void) | undefined;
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
    return this.heard && this.idle && !this.speaking && !this.userTurn;
  }

  /** A new peer: nothing is said before the caller has heard the ready tone. */
  connected(): void {
    this.heard = false;
    this.cancelTone?.();
    this.cancelTone = this.scheduler.after(READY_TONE_MS, () => this.readyToneEnded());
  }

  readyToneEnded(): void {
    this.cancelTone?.();
    this.cancelTone = undefined;
    this.heard = true;
    this.schedule();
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
    this.cancelTone?.();
    this.cancelTone = undefined;
    this.heard = false;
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
    const parts: string[] = [];
    const add = (text: string) => parts.push(text);
    for (const { input, replyTo, reply, ownAnswer } of entries) {
      if (ownAnswer && typeof input !== 'string') {
        if (replyTo) add(quoted(replyTo));
        // An input carries user content only, so the own answer is named inside it.
        add(
          JSON.stringify({
            assistantReply: { role: 'assistant', text: input.text, replyTo: replyTo?.id },
          }),
        );
        if (reply) add(reply);
      } else add(typeof input === 'string' ? input : quoted(input));
    }
    const ids = entries.flatMap(({ input }) => (typeof input === 'string' ? [] : [input.id]));
    const revision = this.revision;
    if (spoken) this.busy();
    const accepted = this.send(geminiInput(parts, spoken ? 'queue' : 'silent'));
    if (revision !== this.revision) return;
    if (accepted) this.sent(ids, spoken ? 'spoken' : 'silent');
    else {
      this.queue.unshift(...entries);
      this.idle = true;
    }
  }
}
