import type { Store } from '@ovh/core';
import { BasisFiles } from '../../platform/basis-files';
import { scheduler } from '../../platform/provider';
import { bytesHash } from '../../platform/runtime';
import { basisRetention } from '../basis-retention';
import type { AttachmentId, SessionId } from '@ovh/core/contracts';
import { clientFiles } from '../client-files';
import type { configuration } from '../configuration';
import { followFiles } from '../file-artifacts';
import { attachmentFiles } from './owned-runtime';

/** The stored files of a runtime, the addresses for senders and the artifacts of the files. */
export function fileServices(
  loaded: ReturnType<typeof configuration>,
  store: Store,
  cleanup: Array<() => void>,
  current: () => SessionId,
) {
  const attachments = attachmentFiles(loaded);
  cleanup.unshift(followFiles({ store, files: attachments, folder: loaded.cwd }));
  const folder = bytesHash(Buffer.from(loaded.cwd)).slice(0, 32);
  const basis = new BasisFiles(`${loaded.home}/state/basis-files/${folder}`);
  store.workspace.followBasisNames((id) => basis.get(id as AttachmentId)?.name);
  const retention = { store, folder: loaded.cwd, files: basis, now: Date.now };
  cleanup.unshift(basisRetention(retention, scheduler));
  return { attachments, files: clientFiles(store, loaded, attachments, basis, current) };
}
