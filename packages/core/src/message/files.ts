import { conversationId } from '../backend-contracts';
import { InputError } from '../contracts';
import type { AttachmentId, SessionId, TranscriptAttachment, UploadedFile } from '../contracts';

/** A complete file of one conversation, without its content. */
export type StoredFile = (session: SessionId, id: AttachmentId) => UploadedFile | undefined;

/** What the destination conversation holds for the named IDs. One unknown ID rejects the notice. */
export function noticeFiles(
  stored: StoredFile | undefined,
  session: SessionId,
  ids: AttachmentId[],
): UploadedFile[] {
  return ids.map((id) => {
    const file = stored?.(session, id);
    if (!file)
      throw new InputError(
        `File ${id} is not in the destination conversation. Nothing was sent. Upload it there with file_upload first.`,
      );
    return file;
  });
}

/** How the transcript and the inbox name these files, so that the browser can load them. */
export function fileAttachments(session: SessionId, files: UploadedFile[]): TranscriptAttachment[] {
  const conversation = conversationId(session);
  return files.map(({ file_id, name, media_type: mediaType }) => ({
    kind: mediaType.startsWith('image/') ? 'image' : 'file',
    reference: `/v1/conversations/${conversation}/attachments/${file_id}`,
    name,
    mediaType,
  }));
}
