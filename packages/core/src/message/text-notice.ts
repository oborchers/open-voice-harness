import type { ArtifactId, TranscriptToolEvent } from '../contracts';
import { MessageCreation } from './creation';
import type { Messages } from './messages';

/**
 * A text that another sender put into this conversation, announced once by the running call,
 * without its content. It expires with that call: the next one finds the text in its state.
 * The card is its place in the transcript.
 */
export function announceText(
  messages: Messages,
  notice: { sender: string; text: string; artifactId: ArtifactId; card: TranscriptToolEvent },
): void {
  const { sender, text, artifactId, card } = notice;
  new MessageCreation(messages.ports).create(
    {
      type: 'notify',
      sender,
      principal: 'runtime',
      priority: 'pause',
      text,
      originId: artifactId,
      only_if_active: true,
      createdAt: messages.ports.clock.now(),
    },
    undefined,
    { text: '', toolEvent: card },
  );
}
