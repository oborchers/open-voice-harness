import { useEffect } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { Ports } from './hooks';

/**
 * A text of another sender counts as read while the user has it in view in a visible window.
 * Coming back to it marks it again, so an unread choice made elsewhere lasts while it stays open.
 */
export function useTextRead(
  { api, env }: Pick<Ports, 'api' | 'env'>,
  artifact: Artifact | undefined,
  inView: boolean,
) {
  const id = artifact?.id;
  const revision = artifact?.data.received?.revision;
  useEffect(() => {
    if (!id || revision === undefined || !inView) return;
    let marked = false;
    const mark = () => {
      const visible = env.pageVisible();
      if (visible && !marked)
        api.inbox.setRead({ id, readRevision: revision }, 'read').catch(() => {
          // A newer version is marked on its own; a lost write is tried at the next return.
          marked = false;
        });
      marked = visible;
    };
    mark();
    return env.watchPage(mark);
  }, [api, env, id, revision, inView]);
}
