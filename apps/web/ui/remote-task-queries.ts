import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RemoteTaskEnd, RemoteTaskStatus } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { RecordedActivity } from '../state/recorded-activity';

const root = 'remote-tasks';
// Outside the prefix above: the outcomes are known here only and are never read again.
const endedKey = ['ended-remote-tasks'];
const none: ReadonlyMap<string, Ended> = new Map();

/** A task that the user ended here, kept so that its row can still say how. */
interface Ended {
  conversation: string;
  task: RemoteTaskStatus;
  status: RemoteTaskEnd['status'];
}
// Status checks leave no event, so the time of the last answer is read again while tasks are open.
const refreshAfter = 30000;

export interface RemoteTasks {
  tasks: RemoteTaskStatus[];
  /** When the list was read, the reference for how long a task has not changed. */
  readAt: number;
  end(task: RemoteTaskStatus): void;
  ending: string | undefined;
  failed: string | undefined;
  /** The tasks of this conversation that the user ended here, by call ID. */
  ended: ReadonlyMap<string, Ended>;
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
  // Kept in the cache, so that it survives a change to another area and back.
  const { data: ended } = useQuery({
    queryKey: endedKey,
    queryFn: () => none,
    initialData: none,
    enabled: false,
    gcTime: Infinity,
  });
  const ending = useMutation({
    mutationFn: ({ id, task }: { id: string; task: RemoteTaskStatus }) =>
      api.endRemoteTask(id, task.callId),
    onSuccess: ({ status }, { id, task }) =>
      client.setQueryData<ReadonlyMap<string, Ended>>(endedKey, (known) =>
        new Map(known).set(task.callId, { conversation: id, task, status }),
      ),
    onSettled: () => client.invalidateQueries({ queryKey: [root] }),
  });
  const { variables } = ending;
  const current = variables?.id === conversation ? variables?.task.callId : undefined;
  return {
    tasks: (conversation && query.data?.tasks) || [],
    readAt: query.dataUpdatedAt,
    end: (task) => ending.mutate({ id: conversation!, task }),
    ending: ending.isPending ? current : undefined,
    failed: ending.isError ? current : undefined,
    ended: new Map([...ended].filter(([, entry]) => entry.conversation === conversation)),
  };
}
