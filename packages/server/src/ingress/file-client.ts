import type {
  ConversationAttachment,
  FileDownloadTicket,
  FileLookup,
  FileUpload,
  FileUploadTicket,
  UploadedFile,
} from '@ovh/core/contracts';
import type { ArtifactSender } from './artifact-client';

/** The data routes, followed by the secret that alone grants access to them. */
export const transferPath = '/v1/file-transfers/';

export const fileMissing = 'File not found';

/**
 * Files an authenticated sender puts into and fetches from conversations of this working
 * folder. Bytes go over one-time addresses, never through a model. `host` is the checked
 * Host header of the request, which decides the origin of an address.
 */
export interface ClientFiles {
  upload(sender: ArtifactSender, input: FileUpload, host: string): Promise<FileUploadTicket>;
  /** Undefined for a file this conversation does not have. */
  download(input: FileLookup, host: string): FileDownloadTicket | undefined;
  /** Undefined for an unknown or expired upload address. */
  receiver(
    secret: string,
  ): { size: number; store(bytes: Uint8Array): Promise<UploadedFile> } | undefined;
  /** Undefined for an unknown or expired download address. */
  content(secret: string): { attachment: ConversationAttachment; bytes: Uint8Array } | undefined;
}
