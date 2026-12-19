import { InputError } from '../contracts';
import type { AttachmentContent, AttachmentId } from '../contracts';

/** Resolve before admission so invalid references never create accepted or uncertain work. */
export function resolveAgentAttachments(
  ids: AttachmentId[],
  resolve?: (ids: AttachmentId[]) => AttachmentContent[],
): AttachmentContent[] {
  if (!ids.length) return [];
  try {
    if (!resolve) throw new Error('Attachment input unavailable');
    return resolve(ids);
  } catch {
    throw new InputError('Attachment not found in this conversation');
  }
}
