import type {
  AttachmentId,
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

export interface FileBytes {
  attachment: { name: string; mediaType: string };
  bytes: Uint8Array;
}

/**
 * Files an authenticated sender puts into and fetches from conversations of this working
 * folder, or keeps with the folder itself as the basis of a decision or sheet. Bytes go over one-time addresses, never through a model. `host` is the checked
 * Host header of the request, which decides the origin of an address.
 */
export interface ClientFiles {
  upload(sender: ArtifactSender, input: FileUpload, host: string): Promise<FileUploadTicket>;
  /**
   * Undefined for a file this conversation does not have, or a basis file of another sender.
   * `principal` is the sender who asks; the user has none and reads every basis file.
   */
  download(
    input: FileLookup,
    host: string,
    principal: string | undefined,
  ): FileDownloadTicket | undefined;
  /** The bytes of a basis file, by the same rule. */
  read(file: AttachmentId, principal: string | undefined): FileBytes | undefined;
  /** Undefined for an unknown or expired upload address. */
  receiver(
    secret: string,
  ): { size: number; store(bytes: Uint8Array): Promise<UploadedFile> } | undefined;
  /** Undefined for an unknown or expired download address. */
  content(secret: string): FileBytes | undefined;
}
