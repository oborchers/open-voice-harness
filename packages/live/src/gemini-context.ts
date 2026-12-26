import type { ExternalEnvelope, InjectionMode, ProfileText, Scheduler } from '@ovh/core/contracts';
import type { GeminiInput } from './generated/provider-contracts';
import { quoted } from './protocol';

// Without a word from the page, the ready tone counts as heard after this long.
const READY_TONE_MS = 4000;
// The page reports quiet early. The caller often goes on, and Google's word of the turn takes a
// moment, so the quiet counts only after this long.
const PAUSE_MS = 1000;

interface Entry {
  input: ExternalEnvelope | ProfileText;
  mode: InjectionMode;
  replyTo?: ExternalEnvelope;
  ownAnswer?: true;
  reply?: ProfileText;
  admit: (() => boolean) | undefined;
}

/** Without a mode the input is a turn of its own. `queue` waits for the current answer. */
function geminiInput(texts: string[], mode?: GeminiInput['mode']): GeminiInput {
  return {
    event_type: 'input',
    content: texts.map((text) => ({ type: 'text', text })),
    ...(mode ? { mode } : {}),
  };
}

// Google accepts 256 KiB in one message. The rest is room for the frame and its escaping.
const INPUT_BYTES = 180_000;
// One character needs at most six bytes in JSON.
const PART_CHARS = INPUT_BYTES / 6;

const jsonBytes = (text: string) => new TextEncoder().encode(JSON.stringify(text)).length;

/** The first half of a character that takes two UTF-16 units. */
function opensPair(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

/**
 * A text stays whole, so that quoted content keeps its marker, unless it alone exceeds a message.
 * No cut separates the two halves of one character.
 */
function pieces(text: string): string[] {
  if (jsonBytes(text) <= INPUT_BYTES) return [text];
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + PART_CHARS, text.length);
    if (opensPair(text.charCodeAt(end - 1))) end--;
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

function grouped(texts: string[]): string[][] {
  const groups: string[][] = [];
  let size = INPUT_BYTES;
  for (const part of texts.flatMap(pieces)) {
    const bytes = jsonBytes(part);
    if (size + bytes > INPUT_BYTES) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(part);
    size += bytes;
  }
  return groups;
}

/**
 * One data channel message is bounded, so much text goes as several inputs. Only the last one
 * carries the mode that asks for speech, after the model has all of it.
 */
export function geminiInputs(texts: string[], mode?: GeminiInput['mode']): GeminiInput[] {
  const groups = grouped(texts);
  return groups.map((group, index) =>
    geminiInput(group, index === groups.length - 1 ? mode : 'silent'),
  );
}

/** What one queued entry puts into the input. */
function words({ input, replyTo, reply, ownAnswer }: Entry): string[] {
  if (!ownAnswer || typeof input === 'string')
    return [typeof input === 'string' ? input : quoted(input)];
  return [
    ...(replyTo ? [quoted(replyTo)] : []),
    // An input carries user content only, so the own answer is named inside it.
    JSON.stringify({
      assistantReply: { role: 'assistant', text: input.text, replyTo: replyTo?.id },
    }),
    ...(reply ? [reply] : []),
  ];
}

export class GeminiContext {
  private idle = false;
  private speaking = false;
  private cancelPause: (() => void) | undefined;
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
    return this.heard && this.idle && !this.speaking && !this.cancelPause && !this.userTurn;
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

  /** The page's own detection also hears noise, so it holds back only while it hears speech. */
  activity(speaking: boolean): void {
    const ended = this.speaking && !speaking;
    this.speaking = speaking;
    if (speaking) this.endPause();
    else if (ended)
      this.cancelPause = this.scheduler.after(PAUSE_MS, () => {
        this.cancelPause = undefined;
        this.schedule();
      });
  }

  private endPause(): void {
    this.cancelPause?.();
    this.cancelPause = undefined;
  }

  userInput(): void {
    this.userTurn = true;
    this.busy();
  }

  tools(pending: boolean): void {
    this.toolsPending = pending;
    if (!pending) this.schedule();
  }

  /** Google is done. While the page hears speech, a turn that Google opened may be the next one. */
  boundary(): void {
    if (!this.speaking) this.userTurn = false;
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
    this.endPause();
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
    const parts = entries.flatMap(words);
    const ids = entries.flatMap(({ input }) => (typeof input === 'string' ? [] : [input.id]));
    const revision = this.revision;
    if (spoken) this.busy();
    const accepted = geminiInputs(parts, spoken ? 'queue' : 'silent').every((frame) =>
      this.send(frame),
    );
    if (revision !== this.revision) return;
    if (accepted) this.sent(ids, spoken ? 'spoken' : 'silent');
    else {
      this.queue.unshift(...entries);
      this.idle = true;
    }
  }
}
