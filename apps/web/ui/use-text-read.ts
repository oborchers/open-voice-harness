import { useEffect } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { Ports } from './hooks';
import { useReportSeen } from './inbox-queries';

/** A text of another sender counts as seen while the user has it in view in a visible window. */
export function useTextRead(
  { api, env }: Pick<Ports, 'api' | 'env'>,
  artifact: Artifact | undefined,
  inView: boolean,
) {
  const report = useReportSeen(api.inbox);
  const id = artifact?.id;
  const revision = artifact?.data.received?.revision;
  useEffect(() => {
    if (!id || revision === undefined || !inView) return;
    const mark = () => {
      if (env.pageVisible()) report({ id, readRevision: revision });
    };
    mark();
    return env.watchPage(mark);
  }, [report, env, id, revision, inView]);
}
