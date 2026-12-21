import { localAttachmentId } from '@ovh/core/contracts';
import type { AttachmentAvailability, AttachmentId, TranscriptEntry } from '@ovh/core/contracts';
import { threadItemTarget, type ThreadItem } from './thread';

export interface FileOccurrence {
  target: string;
  /** Where the message lies in the transcript, for opening it when it is not on screen. */
  sequence?: number;
  number: number;
  time: string;
}

export interface ConversationFile {
  reference: string;
  id: AttachmentId | undefined;
  name: string;
  availability: AttachmentAvailability | undefined;
  occurrences: FileOccurrence[];
}

function confirmedAvailability(
  conversation: string,
  history: readonly TranscriptEntry[] | undefined,
) {
  const checked = new Map<string, AttachmentAvailability>();
  for (const entry of history ?? []) {
    if (entry.conversationId !== conversation || entry.toolDelivery) continue;
    for (const attachment of entry.attachments ?? []) {
      const state = attachment.availability ?? attachment.availabilityIssue;
      if (state) checked.set(attachment.reference, state);
    }
  }
  return checked;
}

export function conversationFiles(
  conversation: string,
  items: readonly ThreadItem[],
  history: readonly TranscriptEntry[] | undefined,
): ConversationFile[] {
  const checked = confirmedAvailability(conversation, history);
  const files = new Map<string, ConversationFile>();
  for (const [index, item] of items.entries()) {
    if (!item.attachments?.length) continue;
    const target = threadItemTarget(item);
    for (const { reference, name, problem } of item.attachments) {
      if (problem) continue;
      let file = files.get(reference);
      if (!file) {
        const id = localAttachmentId(reference, conversation);
        file = {
          reference,
          id,
          name: name || 'Unnamed file',
          availability: id ? checked.get(reference) : undefined,
          occurrences: [],
        };
        files.set(reference, file);
      }
      if (file.occurrences.at(-1)?.target !== target)
        file.occurrences.push({
          target,
          ...(item.sequence === undefined ? {} : { sequence: item.sequence }),
          number: index + 1,
          time: item.time,
        });
    }
  }
  return [...files.values()];
}
