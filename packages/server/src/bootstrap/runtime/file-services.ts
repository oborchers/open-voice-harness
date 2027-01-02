import type { Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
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
  return { attachments, files: clientFiles(store, loaded, attachments, current) };
}
