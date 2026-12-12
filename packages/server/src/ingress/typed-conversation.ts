import { conversationId, externalEnvelope, taskText, profileText } from '@ovh/core';
import type { EffectGate, Messages, Store } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type {
  AttachmentContent,
  AttachmentId,
  LiveAdapter,
  LiveTool,
  ModelExchange,
  ModelProvider,
  ToolBatchRunner,
  SessionId,
  TypedMessage,
  TypedMessageInput,
  TypedMessageId,
  JsonValue,
  LiveEvent,
} from '@ovh/core/contracts';
import type { ConversationAttachments } from '@ovh/core/contracts';
import type { VoiceRelay } from './audio';

export interface TypedConversationOptions {
  store: Store;
  session: SessionId;
  files: ConversationAttachments;
  next(): string;
  now(): string;
  model(): ModelProvider;
  tools(): LiveTool[];
  runToolBatch: ToolBatchRunner;
  instructions: string;
  liveReply?(): string;
  gate: EffectGate;
  live: LiveAdapter;
  audio(): VoiceRelay;
  messages: Messages;
  policy?(): (name: string, input?: JsonValue) => boolean;
}
/** A conversation owns one ordered queue, independent of its selected UI or audio connection. */
export class TypedConversation {
  private tail = Promise.resolve();
  private closed = false;
  private active: { message: TypedMessage; abort: AbortController; inject: boolean } | undefined;
  private injected = '';
  private readonly sent = new Map<string, { message: TypedMessage; generation: number }>();
  private readonly unsubscribe: () => void;
  constructor(private readonly options: TypedConversationOptions) {
    this.unsubscribe = options.live.subscribe((event) => {
      this.typedReceipt(event);
      if (
        event.type === 'ready' &&
        this.active?.inject &&
        options.store.accepts(options.session, { providerGen: event.providerGen })
      )
        this.voiceContext(this.active.message);
    });
  }
  private typedReceipt(event: LiveEvent): void {
    if (event.type === 'injectAck') {
      const sent = this.sent.get(event.id);
      if (sent?.generation !== event.providerGen) return;
      this.sent.delete(event.id);
      this.save({ ...sent.message, state: 'delivered' });
    } else if (
      event.type === 'closed' ||
      (event.type === 'transcript' && event.role === 'assistant') ||
      event.type === 'audio' ||
      event.type === 'outputStarted' ||
      event.type === 'userActivity'
    ) {
      for (const [id, sent] of this.sent) {
        if (sent.generation !== event.providerGen) continue;
        this.sent.delete(id);
        this.save({
          ...sent.message,
          state: 'interrupted',
          error: 'Live text delivery is unconfirmed',
        });
      }
    }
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
  cancel(id: TypedMessageId): TypedMessage {
    const { store, session } = this.options;
    const message = store.typed.get(id);
    if (!message || message.conversationId !== conversationId(session))
      throw new InputError('Message not found');
    if (message.state !== 'queued' && message.state !== 'running') return message;
    if (this.active?.message.id === id) this.active.abort.abort();
    const cancelled = { ...message, state: 'interrupted', error: 'Cancelled by user' } as const;
    this.save(cancelled);
    return cancelled;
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
    if (this.options.live.inject(context, 'silent') === false) return;
    this.injected = identity;
  }
  private get canInject(): boolean {
    return this.options.live.capabilities.contextInjection !== 'unsupported';
  }
  private async deliverLiveText(message: TypedMessage, signal: AbortSignal): Promise<boolean> {
    const { live } = this.options;
    const reply = profileText(this.options.liveReply?.() ?? '');
    const acknowledged = live.capabilities.typedInput === 'acknowledged';
    if (
      message.input.attachments?.length ||
      !this.options.audio().callState.active ||
      live.capabilities.typedInput === 'text-model' ||
      (acknowledged && !reply.trim()) ||
      !live.sendText
    )
      return false;
    const ready = await this.options.audio().waitForReady(signal);
    signal.throwIfAborted();
    if (!ready)
      throw new InputError('The voice connection ended before this message could be delivered.');
    const input = this.envelope(message.id, message.input.text);
    if (acknowledged) {
      const generation = this.options.store.snapshot(this.options.session).session.providerGen;
      this.sent.set(input.id, { message, generation });
      this.save({ ...message, state: 'sent' });
    }
    if (!live.sendText?.(input, reply)) {
      this.sent.delete(input.id);
      throw new InputError('Live text delivery is unconfirmed');
    }
    if (!acknowledged) this.save({ ...message, state: 'delivered' });
    return true;
  }
  private async run(id: TypedMessageId): Promise<void> {
    const { store, session } = this.options;
    const message = store.typed.get(id)!;
    if (this.closed || message.state !== 'queued') return;
    const active = { message, abort: new AbortController(), inject: false };
    this.active = active;
    const { signal } = active.abort;
    try {
      if (await this.deliverLiveText(message, signal)) return;
      this.save({ ...message, state: 'running' });
      signal.throwIfAborted();
      active.inject = true;
      this.voiceContext(message);
      const attachments = this.attachments(message);
      const answer = await cancellable(this.answer(message, attachments, signal), signal);
      signal.throwIfAborted();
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
      if (signal.aborted) return;
      this.save({
        ...(store.typed.get(id) ?? message),
        state: 'failed',
        error: error instanceof InputError ? error.message : 'Text response failed',
      });
    } finally {
      this.active = undefined;
    }
  }
  private attachments(message: TypedMessage): AttachmentContent[] {
    const { store, session, files } = this.options;
    const history = store.conversations.history(session);
    const end = history.findIndex((entry) => entry.typedMessageId === message.id);
    const previous = history
      .slice(0, end)
      .flatMap((entry) =>
        entry.role === 'user' && entry.typedMessageId
          ? (store.typed.get(entry.typedMessageId)?.input.attachments ?? [])
          : [],
      );
    const current = new Set(message.input.attachments);
    const ids = new Set<AttachmentId>([...previous, ...current]);
    return [...ids].map((id) => {
      const { attachment, data } = files.source(session, id);
      return {
        attachment,
        data,
        external: this.envelope(id, JSON.stringify({ attachment, trust: 'external' })),
        ...(!current.has(id) ? { historical: true } : {}),
      };
    });
  }
  private async answer(
    message: TypedMessage,
    attachments: AttachmentContent[],
    signal: AbortSignal,
  ): Promise<string> {
    const model = this.options.model();
    const exchanges: ModelExchange[] = [];
    const summary = this.context(message);
    const allowed = this.options.policy?.();
    const tools = this.options.tools().filter((tool) => !allowed || allowed(tool.name));
    let answer = '';
    for (let step = 0; ; step++) {
      let partial = '';
      const response = await model.turn(
        {
          instructions: profileText(this.options.instructions),
          task: taskText(message.input.text || 'Respond to the attached external material.'),
          summary,
          exchanges,
          tools,
          attachments,
        },
        signal,
        (delta) => {
          if (signal.aborted) return;
          partial += delta;
          this.save({ ...message, state: 'running', response: appendAnswer(answer, partial) });
        },
      );
      signal.throwIfAborted();
      answer = appendAnswer(answer, response.text);
      if (!response.toolCalls.length) {
        if (!response.text.trim()) throw new InputError('Text model returned no answer');
        return answer;
      }
      const results = await this.options.runToolBatch(
        response.toolCalls,
        tools,
        async (call, index) => {
          const result = await this.options.gate.run(
            {
              scope: 'typed',
              providerCallId: `typed:${message.id}:${step}:${index}`,
              providerGen: 0,
              typedMessageId: message.id,
              name: call.name,
              input: call.input,
            },
            () => !signal.aborted,
            {
              canonical: true,
              callSignal: signal,
              allowedTools:
                allowed && !allowed(call.name, call.input) ? [] : tools.map((tool) => tool.name),
            },
          );
          if (!result) throw new InputError('Typed tool execution was interrupted');
          return result;
        },
      );
      exchanges.push({ response, results });
    }
  }
  close(): void {
    this.closed = true;
    this.active?.abort.abort();
    this.unsubscribe();
    // Queued and running entries remain durable and become interrupted on the next start.
  }
}

function appendAnswer(answer: string, step: string): string {
  return answer && step ? answer + '\n\n' + step : answer || step;
}

/** Release the queue when an adapter ignores cancellation. The turn still checks the signal before effects. */
async function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error('Text message cancelled'));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
