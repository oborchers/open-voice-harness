import { localAttachmentId } from '@ovh/core/contracts';
import type {
  ArtifactSummary,
  AttachmentAvailability,
  AttachmentId,
  TranscriptEntry,
} from '@ovh/core/contracts';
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
  /** The artifact of a PDF or HTML file, which its row opens. */
  sheet?: ArtifactSummary;
}

/**
 * One row for each file. A PDF or HTML file takes its artifact along, and one that no message
 * shows is listed all the same.
 */
export function withSheets(
  conversation: string,
  files: readonly ConversationFile[],
  texts: readonly ArtifactSummary[] | undefined,
): ConversationFile[] {
  const sheets = new Map(texts?.flatMap((text) => (text.file ? [[text.file.id, text]] : [])));
  const listed = files.map((file) => {
    const sheet = file.id && sheets.get(file.id);
    if (!sheet) return file;
    sheets.delete(file.id!);
    return { ...file, sheet };
  });
  const unseen = [...sheets.values()].map((sheet) => ({
    reference: `/v1/conversations/${conversation}/attachments/${sheet.file!.id}`,
    id: sheet.file!.id,
    name: sheet.file!.name,
    availability: 'available' as const,
    occurrences: [],
    sheet,
  }));
  return [...listed, ...unseen];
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
