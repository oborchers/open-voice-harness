import { externalEnvelope, profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  ConversationAttachments,
  LiveAdapter,
  ModelExchange,
  ModelStep,
  SessionId,
  TypedMessage,
} from '@ovh/core/contracts';

interface TypedReplyOptions {
  store: Store;
  session: SessionId;
  live: Pick<LiveAdapter, 'appendAssistant'>;
  files: Pick<ConversationAttachments, 'metadata'>;
  now(): string;
  audio(): { callState: { ready: boolean } };
  spokenReply?(): string;
}

/** Whether every tool of the last step reported success, so that no words are needed. */
export function carriedOut(last: ModelExchange | undefined): boolean {
  return (
    !!last?.results.length &&
    last.results.every(
      ({ text }) => (JSON.parse(text) as { status?: string }).status === 'succeeded',
    )
  );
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
          attachments: (message.input.attachments ?? []).map((id) => {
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
    text: answer.trim() ? answer : 'Done with a tool, nothing to add.',
  });
  // Without an answer the call only learns that the request is settled.
  const reply = answer.trim() ? options.spokenReply?.() : undefined;
  try {
    if (live.appendAssistant(input, response, reply ? profileText(reply) : undefined)) return;
  } catch {
    // The text answer is complete even if its optional Live context could not be sent.
  }
  store.recordEvent(session, 'conversation.reply_context_failed', { typedMessageId: message.id });
}
