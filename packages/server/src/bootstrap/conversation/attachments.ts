import { externalEnvelope, type Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
import type { AttachmentFiles } from '../../platform/attachments';
import { clock } from '../../platform/runtime';

export function agentAttachmentContent(
  files: AttachmentFiles,
  store: Store,
  session: SessionId,
  ids: import('@ovh/core/contracts').AttachmentId[],
) {
  return ids.map((id) => {
    const { attachment, data, location } = files.source(session, id);
    return {
      attachment,
      data,
      external: externalEnvelope(store, session, {
        id,
        source: `attachment:${id}`,
        kind: 'attachment',
        time: clock.now(),
        text: JSON.stringify({ attachment, location, trust: 'external' }),
      }),
    };
  });
}
