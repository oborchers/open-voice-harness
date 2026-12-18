import { conversationId, externalEnvelope, taskText, profileText } from '@ovh/core';
import type { EffectGate, Messages, Store } from '@ovh/core';
import { InputError, parseId, previewsAgentFolder } from '@ovh/core/contracts';
import type {
  LiveAdapter,
  LiveEvent,
  LiveTool,
  ModelExchange,
  ModelProvider,
  ModelStep,
  ToolBatchRunner,
  SessionId,
  TypedMessage,
  TypedMessageDelta,
  TypedMessageInput,
  TypedMessageId,
  JsonValue,
} from '@ovh/core/contracts';
import type { ConversationAttachments } from '@ovh/core/contracts';
import type { VoiceRelay } from './audio';
import { TypedContext } from './typed-context';

function allowedInBatch(
  tools: readonly LiveTool[],
  calls: readonly { name: string }[],
  allowed: ((name: string, input: JsonValue) => boolean) | undefined,
) {
  const preview = previewsAgentFolder(calls);
  const names = new Set(tools.map(({ name }) => name));
  return ({ name, input }: { name: string; input: JsonValue }) =>
    names.has(name) && (!preview || name !== 'agent_submit') && (!allowed || allowed(name, input))
      ? [name]
      : [];
}
function voiceReady(event: LiveEvent): boolean {
  return (
    event.type === 'ready' || (event.type === 'transportRenewed' && event.phase === 'completed')
  );
}

interface SentMessage {
  message: TypedMessage;
  generation: number;
  release(): void;
}
type TranscriptStart = ReturnType<Store['voice']['transcriptStart']>;
type TextRoute = { kind: 'text'; model: ModelProvider; start: TranscriptStart };
type LiveRoute = {
  kind: 'live';
  callId: string;
  reply: ReturnType<typeof profileText>;
  acknowledged: boolean;
};
type AcceptedRoute = TextRoute | LiveRoute;

export interface TypedConversationOptions {
  store: Store;
  session: SessionId;
  files: ConversationAttachments;
  next(): string;
  now(): string;
  model(id: TypedMessageId): ModelProvider;
  tools(): LiveTool[];
  runToolBatch: ToolBatchRunner;
  instructions(): string;
  captureContext(): <T>(work: () => T) => T;
  liveReply?(): string;
  gate: EffectGate;
  live: LiveAdapter;
  audio(): VoiceRelay;
  messages: Messages;
  policy?(): (name: string, input?: JsonValue) => boolean;
  resolveToolInput?(name: string, input: JsonValue): JsonValue;
}
/** A conversation owns one ordered queue, independent of its selected UI or audio connection. */
export class TypedConversation {
  private tail = Promise.resolve();
  private closed = false;
  private active: { message: TypedMessage; abort: AbortController; inject: boolean } | undefined;
  private injected = '';
  private readonly sent = new Map<string, SentMessage>();
  private readonly context: TypedContext;
  private readonly unsubscribe: () => void;
  constructor(private readonly options: TypedConversationOptions) {
    this.context = new TypedContext(options);
    const unsubscribeLive = options.live.subscribe((event) => {
      this.typedReceipt(event);
      if (
        voiceReady(event) &&
        this.active?.inject &&
        options.store.accepts(options.session, { providerGen: event.providerGen })
      )
        this.voiceContext(this.active.message);
    });
    const unsubscribeContext = options.store.subscribe((event) => {
      if (
        event.sessionId === options.session &&
        event.type === 'record.changed' &&
        event.refs.some((id) => id.startsWith('msg_') || id.startsWith('task_'))
      )
        this.context.invalidate();
    });
    this.unsubscribe = () => {
      unsubscribeContext();
      unsubscribeLive();
    };
  }
  private typedReceipt(event: LiveEvent): void {
    if (event.type === 'injectAck') {
      const sent = this.sent.get(event.id);
      if (sent?.generation !== event.providerGen) return;
      this.finishSent(sent);
    } else if (event.type === 'closed' || (event.type === 'error' && event.injectionId)) {
      for (const sent of this.sent.values()) {
        if (sent.generation !== event.providerGen) continue;
        if (event.type === 'error' && event.injectionId !== sent.message.id) continue;
        this.finishSent(
          sent,
          event.type === 'error' ? event.message : 'Live text delivery is unconfirmed',
        );
      }
    }
  }
  private finishSent(sent: SentMessage, error?: string): void {
    this.sent.delete(sent.message.id);
    this.save({
      ...sent.message,
      ...(error ? { state: 'interrupted', error } : { state: 'delivered' }),
    });
    sent.release();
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
      const entry = store.transcript(session, {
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
      if (entry && input.attachments?.length)
        store.conversations.rememberModelAttachments(session, entry.sequence, input.attachments);
      store.recordEvent(session, 'conversation.message', message);
      return id;
    });
    if (fresh) {
      const audio = this.options.audio();
      audio.typedActivity(true);
      const context = this.options.captureContext();
      const instructions = context(() => profileText(this.options.instructions()));
      const route = this.captureRoute(store.typed.get(id)!);
      this.tail = this.tail.then(() => context(() => this.run(id, instructions, route)));
    }
    return store.typed.get(id)!;
  }
  private captureRoute(message: TypedMessage): AcceptedRoute {
    const { store, session, live } = this.options;
    const audio = this.options.audio();
    const call = audio.callState;
    const callId = audio.callId();
    if (call.active && callId && !message.input.attachments?.length && this.supportsLiveText())
      return {
        kind: 'live',
        callId,
        reply: profileText(this.options.liveReply?.() ?? ''),
        acknowledged: live.capabilities.typedInput === 'acknowledged',
      };
    return {
      kind: 'text',
      model: this.captureModel(message.id),
      start: call.active ? store.voice.transcriptStart(session) : undefined,
    };
  }
  private captureModel(id: TypedMessageId): ModelProvider {
    try {
      return this.options.model(id);
    } catch (error) {
      return {
        turn: () => {
          throw error;
        },
      };
    }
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
  private saveDelta(delta: TypedMessageDelta, replace = false): void {
    const { store, session } = this.options;
    store.transaction(() => {
      store.typed.delta(delta, replace);
      store.recordEvent(session, 'conversation.message_delta', delta);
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
  private voiceContext(message: TypedMessage): void {
    if (!this.options.audio().callState.ready || !this.canInject) return;
    const identity = `${message.id}:${this.options.store.session(this.options.session).providerGen}`;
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
  supportsLiveText(): boolean {
    const { live } = this.options;
    const mode = live.capabilities.typedInput;
    return (
      !!live.sendText &&
      mode !== 'text-model' &&
      (mode !== 'acknowledged' || !!this.options.liveReply?.().trim())
    );
  }
  private async deliverLiveText(
    message: TypedMessage,
    signal: AbortSignal,
    route: LiveRoute,
  ): Promise<void> {
    const { live } = this.options;
    const audio = this.options.audio();
    const sameCall = () => audio.callState.active && audio.callId() === route.callId;
    const ready = sameCall() && (await audio.waitForReady(signal));
    signal.throwIfAborted();
    if (!ready || !sameCall()) {
      this.save({
        ...message,
        state: 'interrupted',
        error: 'The voice connection ended before this message could be delivered.',
      });
      return;
    }
    const input = this.envelope(message.id, message.input.text);
    const receipt = Promise.withResolvers<void>();
    const { store, session } = this.options;
    const generation = store.session(session).providerGen;
    if (route.acknowledged) {
      this.sent.set(input.id, { message, generation, release: receipt.resolve });
      this.save({ ...message, state: 'sent' });
    }
    if (!live.sendText?.(input, route.reply)) {
      this.sent.delete(input.id);
      throw new InputError('Live text delivery is unconfirmed');
    }
    store.usage.includeLiveText(session, generation, message.id);
    if (route.acknowledged) await receipt.promise;
    else this.save({ ...message, state: 'delivered' });
  }
  private async run(
    id: TypedMessageId,
    instructions: ReturnType<typeof profileText>,
    route: AcceptedRoute,
  ): Promise<void> {
    const { store, session } = this.options;
    const message = store.typed.get(id)!;
    if (this.closed || message.state !== 'queued') return;
    const active = { message, abort: new AbortController(), inject: false };
    this.active = active;
    const { signal } = active.abort;
    try {
      if (route.kind === 'live') return await this.deliverLiveText(message, signal, route);
      this.save({ ...message, state: 'running' });
      signal.throwIfAborted();
      // Silent Live context can still prompt speech. For attachments, send only the answer.
      active.inject = !message.input.attachments?.length;
      if (active.inject) this.voiceContext(message);
      const { text: answer, finish } = await cancellable(
        this.answer(message, signal, route.start, instructions, route.model),
        signal,
      );
      signal.throwIfAborted();
      if (answer.trim()) this.options.audio().typedActivity(false);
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
        this.save({
          ...message,
          state: finish === 'limit' ? 'interrupted' : 'completed',
          response: answer,
          finish,
        });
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
  private async answer(
    message: TypedMessage,
    signal: AbortSignal,
    start: TranscriptStart,
    instructions: ReturnType<typeof profileText>,
    model: ModelProvider,
  ): Promise<Pick<ModelStep, 'text' | 'finish'>> {
    const turn = this.context.turn(model, message);
    const { store, session } = this.options;
    const through = store.conversations.typedSequence(session, message.id);
    const exchanges: ModelExchange[] = [];
    const allowed = this.options.policy?.();
    const tools = this.options.tools().filter((tool) => !allowed || allowed(tool.name));
    const task = taskText(message.input.text || 'Respond to the attached external material.');
    let answer = '';
    for (let step = 0; ; step++) {
      const chunks: string[] = [];
      let position = answer.length;
      const response = await turn({ instructions, task, exchanges, tools }, signal, (delta) => {
        if (signal.aborted || !delta) return;
        const text = !chunks.length && answer ? '\n\n' + delta : delta;
        chunks.push(delta);
        this.saveDelta({ id: message.id, position, text });
        position += text.length;
      });
      signal.throwIfAborted();
      if (chunks.join('') !== response.text)
        this.saveDelta(
          {
            id: message.id,
            position: answer.length,
            text: answer && response.text ? '\n\n' + response.text : response.text,
          },
          true,
        );
      answer = appendAnswer(answer, response.text);
      if (response.finish === 'limit') return { text: answer, finish: response.finish };
      if (!response.toolCalls.length) {
        if (!response.text.trim()) throw new InputError('Text model returned no answer');
        return { text: answer, finish: response.finish };
      }
      const userTranscript = store.conversations.userTranscript(session, {
        start,
        through,
        typedOnly: !start,
      });
      const calls = response.toolCalls.map((call) => ({
        ...call,
        input: this.options.resolveToolInput?.(call.name, call.input) ?? call.input,
      }));
      const batchTools = allowedInBatch(tools, calls, allowed);
      const results = await this.options.runToolBatch(calls, tools, async (call, index) => {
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
            signal,
            userTranscript,
            allowedTools: batchTools(call),
          },
        );
        if (!result) throw new InputError('Typed tool execution was interrupted');
        return result;
      });
      exchanges.push({ response, results });
    }
  }
  close(): void {
    this.closed = true;
    this.active?.abort.abort();
    this.unsubscribe();
    for (const sent of this.sent.values())
      this.finishSent(sent, 'Live text delivery is unconfirmed');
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
