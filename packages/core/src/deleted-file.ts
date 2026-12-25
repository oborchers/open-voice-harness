import type { AttachmentId, TranscriptAttachment } from './contracts';

/** What stays where a deleted file was: that there was one. No name and nothing to load. */
export function deletedFile(id: AttachmentId): TranscriptAttachment {
  return {
    kind: 'file',
    reference: `ovh:deleted/${id}`,
    name: 'File deleted',
    problem: 'File deleted',
  };
}
