import { externalEnvelope, profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  ConversationAttachments,
  LiveAdapter,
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
  audio(): { callState: { ready: boolean }; expectTypedReply(text: string): void };
  spokenReply?(): string;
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
    text: answer,
  });
  const reply = options.spokenReply?.();
  if (reply) options.audio().expectTypedReply(answer);
  try {
    if (live.appendAssistant(input, response, reply ? profileText(reply) : undefined)) return;
  } catch {
    // The text answer is complete even if its optional Live context could not be sent.
  }
  if (reply) options.audio().expectTypedReply('');
  store.recordEvent(session, 'conversation.reply_context_failed', { typedMessageId: message.id });
}
