import { conversationId, externalEnvelope, taskText, profileText } from '@ovh/core';
import type { EffectGate, Messages, Store } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type {
  AttachmentContent,
  LiveAdapter,
  LiveTool,
  ModelExchange,
  ModelProvider,
  Scheduler,
  SessionId,
  TypedMessage,
  TypedMessageInput,
  TypedMessageId,
  JsonValue,
} from '@ovh/core/contracts';
import type { ConversationAttachments } from '@ovh/core/contracts';
import type { VoiceRelay } from './audio';
import { stateUpdates } from './voice-context';

export interface TypedConversationOptions {
  store: Store;
  session: SessionId;
  files: ConversationAttachments;
  next(): string;
  now(): string;
  scheduler: Scheduler;
  model(): ModelProvider;
  tools(): LiveTool[];
  instructions: string;
  gate: EffectGate;
  live: LiveAdapter;
  audio(): VoiceRelay;
  messages: Messages;
  policy?(): (name: string, input?: JsonValue) => boolean;
}
/** A conversation owns one ordered queue, independent of its selected UI or audio connection. */
export class TypedConversation {
  private tail = Promise.resolve();
  private readonly abort = new AbortController();
  private active: TypedMessage | undefined;
  private injected = '';
  private readonly unsubscribe: () => void;
  constructor(private readonly options: TypedConversationOptions) {
    this.unsubscribe = options.live.subscribe((event) => {
      if (
        event.type === 'ready' &&
        this.active &&
        options.store.accepts(options.session, { providerGen: event.providerGen })
      )
        this.voiceContext(this.active);
    });
  }
  submit(input: TypedMessageInput, principal: string, key: string): TypedMessage {
    const { store, session } = this.options;
    let fresh = false;
    const id = store.mutate(`${principal}:typed:${session}`, key, JSON.stringify(input), () => {
      fresh = true;
      const id = parseId('txt', this.options.next());
      const message: TypedMessage = {
        id,
        conversationId: conversationId(session),
        input,
        state: 'queued',
      };
      store.typed.put(session, message);
      store.transcript(session, {
        role: 'user',
        text: input.text,
        origin: 'typed',
        hearing: 'received',
        typedMessageId: id,
        attachments: (input.attachments ?? []).map((id) => {
          const { kind, reference, name, mediaType } = this.options.files.metadata(session, id);
          return { kind, reference, name, mediaType };
        }),
      });
      store.recordEvent(session, 'conversation.message', message);
      return id;
    });
    if (fresh) this.tail = this.tail.then(() => this.run(id));
    return store.typed.get(id)!;
  }
  private save(message: TypedMessage): void {
    const { store, session } = this.options;
    store.transaction(() => {
      store.typed.put(session, message);
      store.recordEvent(session, 'conversation.message', message);
    });
  }
  private envelope(id: string, text: string) {
    return externalEnvelope(this.options.store, this.options.session, {
      id,
      source: 'user:typed',
      kind: 'typed',
      time: this.options.now(),
      text,
    });
  }
  private context(message: TypedMessage) {
    const history = this.options.store.conversations.history(this.options.session);
    const end = history.findIndex((entry) => entry.typedMessageId === message.id);
    const memory = this.options.store.conversation.read(this.options.session);
    return this.envelope(
      message.id,
      JSON.stringify({
        history: history
          .filter(
            (entry, index) =>
              index < end ||
              (entry.role === 'assistant' &&
                history
                  .slice(0, end)
                  .some(
                    (prior) =>
                      prior.typedMessageId && prior.typedMessageId === entry.typedMessageId,
                  )),
          )
          .map((entry) => ({ role: entry.role, text: entry.text, attachments: entry.attachments })),
        summary: memory.summary,
        current: message.input,
      }),
    );
  }
  private voiceContext(message: TypedMessage): void {
    if (!this.options.audio().callState.ready || !this.canInject) return;
    const identity = `${message.id}:${this.options.store.snapshot(this.options.session).session.providerGen}`;
    if (this.injected === identity) return;
    const context = this.envelope(
      `${message.id}_voice`,
      JSON.stringify({ callerTyped: message.input, responsePending: true }),
    );
    for (const part of stateUpdates(this.options.store, this.options.session, context))
      this.options.live.inject(part, 'silent');
    this.injected = identity;
  }
  private get canInject(): boolean {
    return this.options.live.capabilities.contextInjection !== 'unsupported';
  }
  private async deliverLiveText(message: TypedMessage): Promise<boolean> {
    const { live } = this.options;
    if (
      message.input.attachments?.length ||
      !this.options.audio().callState.active ||
      !live.sendText
    )
      return false;
    if (!this.options.audio().callState.ready) await this.waitForVoiceReady();
    this.abort.signal.throwIfAborted();
    if (!this.options.audio().callState.ready)
      throw new InputError('The voice connection is still starting. Try again when it is ready.');
    const input = this.envelope(message.id, message.input.text);
    if (!live.sendText?.(input))
      throw new InputError('The voice connection could not accept this message. Try again.');
    this.save({ ...message, state: 'delivered' });
    return true;
  }
  private waitForVoiceReady(): Promise<void> {
    const { live, scheduler, store, session } = this.options;
    const { signal } = this.abort;
    return new Promise((resolve) => {
      const finish = () => {
        cancel();
        unsubscribe();
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const cancel = scheduler.after(5000, finish);
      const unsubscribe = live.subscribe((event) => {
        if (event.type === 'ready' && store.accepts(session, { providerGen: event.providerGen }))
          finish();
      });
      signal.addEventListener('abort', finish, { once: true });
    });
  }
  private async run(id: TypedMessageId): Promise<void> {
    const { store, session } = this.options;
    const message = store.typed.get(id)!;
    try {
      this.abort.signal.throwIfAborted();
      this.save({ ...message, state: 'running' });
      if (await this.deliverLiveText(message)) return;
      this.active = message;
      this.voiceContext(message);
      const attachments = (message.input.attachments ?? []).map((id) => {
        const { attachment, data, location } = this.options.files.source(session, id);
        return {
          attachment,
          data,
          external: this.envelope(id, JSON.stringify({ attachment, location, trust: 'external' })),
        };
      });
      const answer = await this.answer(message, attachments);
      this.abort.signal.throwIfAborted();
      store.transaction(() => {
        if (this.options.audio().callState.active && this.canInject)
          this.options.messages.reply(id, answer, id);
        else
          store.transcript(session, {
            role: 'assistant',
            text: answer,
            origin: 'typed',
            hearing: 'received',
            typedMessageId: id,
          });
        this.save({ ...message, state: 'completed', response: answer });
      });
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.save({
        ...message,
        state: 'failed',
        error: error instanceof InputError ? error.message : 'Text response failed',
      });
    } finally {
      this.active = undefined;
    }
  }
  private async answer(message: TypedMessage, attachments: AttachmentContent[]): Promise<string> {
    const model = this.options.model();
    const exchanges: ModelExchange[] = [];
    const summary = this.context(message);
    const allowed = this.options.policy?.();
    const tools = this.options.tools().filter((tool) => !allowed || allowed(tool.name));
    for (let step = 0; step < 16; step++) {
      const response = await model.turn(
        {
          instructions: profileText(this.options.instructions),
          task: taskText(message.input.text || 'Respond to the attached external material.'),
          summary,
          exchanges,
          tools,
          attachments,
        },
        this.abort.signal,
      );
      this.abort.signal.throwIfAborted();
      if (!response.toolCalls.length) {
        if (!response.text.trim()) throw new InputError('Text model returned no answer');
        return response.text;
      }
      const results = [];
      for (const [index, call] of response.toolCalls.entries()) {
        const result = await this.options.gate.run(
          {
            providerCallId: `typed:${message.id}:${step}:${index}`,
            providerGen: 0,
            typedMessageId: message.id,
            name: call.name,
            input: call.input,
          },
          () => !this.abort.signal.aborted,
          {
            canonical: true,
            signal: this.abort.signal,
            allowedTools:
              allowed && !allowed(call.name, call.input) ? [] : tools.map((tool) => tool.name),
          },
        );
        if (!result) throw new InputError('Typed tool execution was interrupted');
        results.push(result);
      }
      exchanges.push({ response, results });
    }
    throw new InputError('Text response reached its tool step limit');
  }
  close(): void {
    this.abort.abort();
    this.unsubscribe();
    // Queued and running entries remain durable and become interrupted on the next start.
  }
}
