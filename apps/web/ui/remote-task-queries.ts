import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RemoteTaskStatus } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { RecordedActivity } from '../state/recorded-activity';

const root = 'remote-tasks';
// Status checks leave no event, so the time of the last answer is read again while tasks are open.
const refreshAfter = 30000;

export interface RemoteTasks {
  tasks: RemoteTaskStatus[];
  /** When the list was read, the reference for how long a task has not changed. */
  readAt: number;
  end(call: string): void;
  ending: string | undefined;
  failed: string | undefined;
}

/** The open tasks of other systems, read while the Tasks area is on screen. */
export function useRemoteTasks(
  api: Api,
  conversation: string | undefined,
  recorded: RecordedActivity[],
): RemoteTasks {
  const client = useQueryClient();
  // A task that the history shows as changed is read again.
  const seen = recorded.map(({ id, status }) => `${id}:${status}`).join();
  const query = useQuery({
    queryKey: [root, conversation, seen],
    queryFn: ({ signal }) => api.remoteTasks(conversation!, signal),
    enabled: !!conversation,
    placeholderData: (previous, last) =>
      last?.queryKey[1] === conversation ? previous : undefined,
    refetchInterval: ({ state }) => (state.data?.tasks.length ? refreshAfter : false),
  });
  const ending = useMutation({
    mutationFn: ({ id, call }: { id: string; call: string }) => api.endRemoteTask(id, call),
    onSettled: () => client.invalidateQueries({ queryKey: [root] }),
  });
  const { variables } = ending;
  const current = variables?.id === conversation ? variables?.call : undefined;
  return {
    tasks: (conversation && query.data?.tasks) || [],
    readAt: query.dataUpdatedAt,
    end: (call) => ending.mutate({ id: conversation!, call }),
    ending: ending.isPending ? current : undefined,
    failed: ending.isError ? current : undefined,
  };
}
