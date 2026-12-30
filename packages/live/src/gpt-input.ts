import type {
  ExternalEnvelope,
  InjectionMode,
  LiveEvent,
  ProfileText,
  Scheduler,
} from '@ovh/core/contracts';
import { gptProviderEvents } from './provider-events';
import {
  appendContent,
  appendTokenCount,
  GptInjectionReceipts,
  instructionAppends,
  splitForAppend,
  startupInstructionEvent,
  type PendingInjection,
} from './gpt-injection';
import { typedHandoffNote } from './protocol';
import type { Responses } from './responses';

interface GptInputPort {
  ready(): boolean;
  generation(): number;
  contextLimit(): number;
  send(payload: string): boolean | undefined;
  startup(payload: string): boolean;
  emit(event: LiveEvent): void;
  error(code: string): void;
  contextTokens(tokens: number): void;
  acknowledged(injection: PendingInjection): void;
}

/** What goes with the appends of one message. */
interface AppendExtras {
  instructions?: string[];
  typed?: ExternalEnvelope;
  /** Puts typed words into the backend and asks it to run. */
  handOver?: ((itemId: string, runId: string) => boolean) | undefined;
}

/** Context budget, append commands and receipts share one connection timeline. */
export class GptInput {
  private injection = 0;
  private contextUsed = 0;
  private speechIdle: (() => void) | undefined;
  readonly receipts: GptInjectionReceipts;
  constructor(
    private readonly port: GptInputPort,
    private readonly scheduler?: Scheduler,
  ) {
    this.receipts = new GptInjectionReceipts(scheduler, (injectionId) =>
      port.emit({
        type: 'error',
        providerGen: port.generation(),
        code: 'provider_observation',
        message: 'Live text delivery is unconfirmed',
        injectionId,
      }),
    );
  }
  resetContextUsed(tokens: number): void {
    this.contextUsed = tokens;
  }
  clear(): void {
    this.receipts.clear();
    this.speechIdle?.();
    this.speechIdle = undefined;
  }
  omitted(id: string, omitted: number): void {
    this.port.emit({ type: 'contextOmitted', providerGen: this.port.generation(), id, omitted });
  }
  private fitAppends(id: string, contents: string[]): boolean {
    const tokens = appendTokenCount(contents);
    if (this.contextUsed + tokens > this.port.contextLimit()) {
      this.omitted(id, contents.length);
      return false;
    }
    this.setContextUsed(this.contextUsed + tokens);
    return true;
  }
  setContextUsed(tokens: number): void {
    this.contextUsed = tokens;
    this.port.contextTokens(tokens);
  }
  inject(input: ExternalEnvelope | ProfileText, mode: InjectionMode): boolean {
    if (!this.port.ready()) throw new Error('Provider is disconnected');
    const contents = splitForAppend(typeof input === 'string' ? input : input.text, (text) =>
      appendContent(input, text),
    );
    return this.append(contents, mode, typeof input === 'string' ? undefined : input.id);
  }
  /** Tell the voice model silently that a request needs nothing more. */
  settle(note: string): void {
    this.append([note], 'silent');
  }
  /** An instruction of OVH itself, which may make the voice model speak. */
  instruct(note: string): void {
    this.append([], 'silent', undefined, { instructions: [note] });
  }
  /**
   * The backend model answers typed words, as it acts on spoken ones. An empty reply leaves
   * them to the text model.
   */
  sendText(
    input: ExternalEnvelope,
    reply: ProfileText | undefined,
    backend: Responses,
    context?: ProfileText,
  ): boolean {
    if (!this.port.ready() || !reply) return false;
    // Live supports user-role messages only at startup. Keep the caller's text
    // in the attributed context and use a separate instruction to redirect speech.
    const contents = splitForAppend(input.text, (text) => appendContent(input, text));
    const instruction = this.speechIdle
      ? `Treat the latest caller-typed message as a new user turn. Stop your previous reply.\n${typedHandoffNote}`
      : typedHandoffNote;
    // What the server knows is no part of the quoted words, so it goes with the instruction.
    const instructions = splitForAppend(
      context ? `${context}\n${instruction}` : instruction,
      (part) => part,
    );
    const handOver = (itemId: string, runId: string) =>
      backend.userMessage(
        itemId,
        runId,
        [context, appendContent(input, input.text)].filter(Boolean).join('\n'),
      );
    return this.append(contents, 'silent', input.id, { instructions, typed: input, handOver });
  }
  appendAssistant(
    input: ExternalEnvelope | undefined,
    answer: ExternalEnvelope,
    reply?: ProfileText,
  ): boolean {
    if (!this.port.ready()) return false;
    if (input && !this.inject(input, 'silent')) return false;
    const contents = splitForAppend(answer.text, (text) =>
      JSON.stringify({
        assistantReply: {
          role: 'assistant',
          text,
          replyTo: input?.id,
        },
      }),
    );
    const instructions = reply ? splitForAppend(reply, (part) => part) : [];
    return this.append(contents, reply ? 'spoken' : 'silent', answer.id, { instructions });
  }
  private append(
    contents: string[],
    mode: InjectionMode,
    contextId?: string,
    { instructions = [], typed, handOver }: AppendExtras = {},
  ): boolean {
    const id = `inject_${++this.injection}`;
    const partId = (part: number) => (part === 0 ? id : `${id}_${part}`);
    contextId ??= id;
    const parts = contents.concat(instructions);
    if (!this.fitAppends(contextId, parts)) return false;
    const type =
      mode === 'spoken' ? gptProviderEvents.appendCommentary : gptProviderEvents.appendThinking;
    const payloads = parts.map((content, part) =>
      JSON.stringify({
        type: part < contents.length ? type : gptProviderEvents.appendInstructions,
        event_id: partId(part),
        delegation_id: null,
        content,
      }),
    );
    // The backend confirms neither command. Both go first, so that a rejection arrives before
    // the acknowledgments. The run is not named as an own command: its rejection ends the wait.
    const [item, run] = [`${id}_item`, `typed_${id}`];
    const forget = this.receipts.track(
      { mode, id: contextId, ...(typed ? { typed } : {}) },
      parts.map((_, part) => partId(part)),
      handOver ? [item, run] : [],
    );
    try {
      if (handOver?.(item, run) === false) throw new Error('Provider rejected backend input');
      for (const payload of payloads)
        if (!this.port.send(payload)) throw new Error('Provider rejected append');
      return true;
    } catch {
      forget();
      this.port.error('provider_backpressure');
      return false;
    }
  }
  ack(id: string): void {
    const injection = this.receipts.acknowledge(id);
    if (!injection) return;
    this.port.acknowledged(injection);
    this.port.emit({
      type: 'injectAck',
      providerGen: this.port.generation(),
      id: injection.id,
      mode: injection.mode,
    });
  }
  steer(
    instruction: ProfileText,
    context?: { interruptionId: string; responseId: string | null },
  ): boolean {
    const bytes = new TextEncoder().encode(instruction).length;
    const eventId = `steer_${++this.injection}`;
    let transportResult: 'accepted' | 'rejected' | 'unavailable' = 'unavailable';
    if (this.port.ready()) {
      try {
        const contents = splitForAppend(instruction, (value) => value);
        transportResult =
          this.fitAppends(eventId, contents) &&
          instructionAppends(contents, eventId).every((command) => this.port.send(command))
            ? 'accepted'
            : 'rejected';
      } catch {
        transportResult = 'rejected';
      }
    }
    this.port.emit({
      type: 'steerResult',
      providerGen: this.port.generation(),
      interruptionId: context?.interruptionId ?? null,
      responseId: context?.responseId ?? null,
      eventId,
      instruction,
      bytes,
      transportResult,
      providerAcceptance: 'unknown',
    });
    return transportResult === 'accepted';
  }
  observeSpeech(): void {
    // Live sends no end-of-speech event. WebRTC also exposes output captions on the sideband.
    this.speechIdle?.();
    this.speechIdle = this.scheduler?.after(1000, () => {
      this.speechIdle = undefined;
    });
  }
  sendStartupInstructions(instructions: string[]): boolean {
    // A control-channel reattach does not start a new conversation.
    const parts = instructions.splice(0);
    if (!parts.length) return true;
    this.setContextUsed(this.contextUsed + appendTokenCount(parts));
    return instructionAppends(parts, startupInstructionEvent).every((command) =>
      this.port.startup(command),
    );
  }
}
