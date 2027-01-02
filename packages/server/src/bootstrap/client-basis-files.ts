import type { AttachmentId } from '@ovh/core/contracts';
import type { BasisFile, BasisFiles } from '../platform/basis-files';

/** Whether an order lets a credential read a file that `owner` uploaded. */
export type Granted = (principal: string, file: { id: string; owner: string }) => boolean;

/** Files of the working folder as senders and the user reach them. */
export function basisTransfers(basis: BasisFiles, granted: Granted) {
  /**
   * The user, who has no principal here, the sender of a file and whoever an order handed it to
   * read it.
   */
  const may = ({ id, principal: owner }: BasisFile, principal: string | undefined) =>
    principal === undefined || owner === principal || granted(principal, { id, owner });
  return {
    has: (id: AttachmentId): boolean => !!basis.get(id),
    keep: (file: Omit<BasisFile, 'size'>, bytes: Uint8Array): void =>
      basis.keep({ ...file, size: bytes.length }, bytes),
    describe(id: AttachmentId, principal: string | undefined) {
      const kept = basis.get(id);
      if (!kept || !may(kept, principal)) return;
      const { name, mediaType, size, sender } = kept;
      return { file_id: id, name, media_type: mediaType, size, sender };
    },
    read(id: AttachmentId, principal: string | undefined) {
      const kept = basis.read(id);
      if (!kept || !may(kept.file, principal)) return;
      const { name, mediaType } = kept.file;
      return { attachment: { name, mediaType }, bytes: kept.bytes };
    },
  };
}
