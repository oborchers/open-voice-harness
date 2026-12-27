import { externalEnvelope, profileText } from '@ovh/core';
import { runtimeErrorClass } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';
import type {
  ConversationAttachments,
  ExternalEnvelope,
  LiveAdapter,
  ModelExchange,
  ModelStep,
  SessionId,
  TypedMessage,
} from '@ovh/core/contracts';

/** Where a typed reply failed: the text model, one of its tools, or the running call. */
export type ReplyStep = 'model' | 'tool' | 'call';

/** The class of a failed reply, without its text. A failed write changes nothing about it. */
export function recordReplyFailure(
  { store, session }: { store: Store; session: SessionId },
  typedMessageId: string,
  { error, step }: { error: unknown; step: ReplyStep },
): void {
  try {
    const errorClass = runtimeErrorClass(error);
    store.recordEvent(session, 'conversation.reply_failed', { typedMessageId, errorClass, step });
  } catch (failure) {
    console.warn('Reply failure was not recorded', runtimeErrorClass(failure));
  }
}

interface TypedReplyOptions {
  store: Store;
  session: SessionId;
  live: Pick<LiveAdapter, 'appendAssistant'>;
  files: Pick<ConversationAttachments, 'metadata' | 'availability'>;
  now(): string;
  audio(): { callState: { ready: boolean } };
  spokenReply?(): string;
}

/** Whether every tool of the turn reported success, so that the model needs no closing words. */
export function carriedOut(exchanges: ModelExchange[]): boolean {
  const results = exchanges.flatMap((exchange) => exchange.results);
  const succeeded = ({ text }: ExternalEnvelope) =>
    (JSON.parse(text) as { status?: string }).status === 'succeeded';
  return results.length > 0 && results.every(succeeded);
}

/** A completed answer is stored once and joins Live as the assistant's own context. */
export function typedReply(
  options: TypedReplyOptions,
  message: TypedMessage,
  answer: string,
  finish: ModelStep['finish'],
  callerAlreadyInContext = false,
): void {
  const { store, session, live } = options;
  store.transaction(() => {
    store.transcript(session, {
      role: 'assistant',
      text: answer,
      origin: 'typed',
      hearing: 'received',
      typedMessageId: message.id,
    });
    const completed = {
      ...message,
      state: finish === 'limit' ? ('interrupted' as const) : ('completed' as const),
      response: answer,
      finish,
    };
    store.typed.put(session, completed);
    store.recordEvent(session, 'conversation.message', completed);
  });
  if (!options.audio().callState.ready || !live.appendAssistant) return;
  const input = callerAlreadyInContext
    ? undefined
    : externalEnvelope(store, session, {
        id: `${message.id}_request`,
        source: 'user:typed',
        kind: 'typed',
        time: options.now(),
        text: JSON.stringify({
          text: message.input.text,
          attachments: (message.input.attachments ?? [])
            .filter((id) => options.files.availability(session, id) !== 'missing')
            .map((id) => {
              const { kind, name, mediaType } = options.files.metadata(session, id);
              return { kind, name, mediaType };
            }),
        }),
      });
  const response = externalEnvelope(store, session, {
    id: `${message.id}_answer`,
    source: 'assistant:typed',
    kind: 'typed',
    time: options.now(),
    text: answer,
  });
  const reply = options.spokenReply?.();
  try {
    if (live.appendAssistant(input, response, reply ? profileText(reply) : undefined)) return;
  } catch {
    // The text answer is complete even if its optional Live context could not be sent.
  }
  store.recordEvent(session, 'conversation.reply_context_failed', { typedMessageId: message.id });
}
