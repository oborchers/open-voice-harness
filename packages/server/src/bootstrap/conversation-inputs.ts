import type { Digest, SessionId } from '@ovh/core/contracts';
import type { ConversationInputControl } from '../ingress/conversation-input-api';
import type { TypedConversation } from '../ingress/typed-conversation';
import type { AttachmentFiles } from '../platform/attachments';
import type { conversationTextChoice } from './conversation-text-choice';

type TextRuntime = {
  typed: Pick<TypedConversation, 'cancel' | 'submit'>;
  textChoice: ReturnType<typeof conversationTextChoice>;
};
export function conversationInputs(
  load: (id: SessionId) => TextRuntime,
  attachments: AttachmentFiles,
  digest: Digest,
): ConversationInputControl {
  return {
    attachments,
    digest,
    textModel: (id, change) =>
      change === undefined ? load(id).textChoice.settings() : load(id).textChoice.save(change),
    cancel: (id, message) => load(id).typed.cancel(message),
    submit: (id, input, principal, key) => load(id).typed.submit(input, principal, key),
  };
}
