import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Artifact } from '@ovh/core/contracts';
import type { Ports } from './hooks';
import { reportSeen } from './seen-reports';

/** A text of another sender counts as seen while the user has it in view in a visible window. */
export function useTextRead(
  { api, env }: Pick<Ports, 'api' | 'env'>,
  artifact: Artifact | undefined,
  inView: boolean,
) {
  const client = useQueryClient();
  const id = artifact?.id;
  const revision = artifact?.data.received?.revision;
  useEffect(() => {
    if (!id || revision === undefined || !inView) return;
    const mark = () => {
      if (env.pageVisible()) reportSeen(client, api.inbox, { id, readRevision: revision });
    };
    mark();
    return env.watchPage(mark);
  }, [api, client, env, id, revision, inView]);
}
