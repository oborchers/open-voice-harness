import type { Clock, DatabasePort, Digest, RecallIndex } from './contracts';
import { ConversationDeletion } from './conversation-deletion';
import type { Kernel } from './kernel';
import type { Workspace } from './composition/workspace';
import { Conversations } from './conversation';
import { InboxRows, Recall, type ReadStateStorePort } from './inbox';
import { ModelHistory, MessageRouting, acceptRetrievedMessages } from './message';
import { ToolCallQueries } from './tool-call';
import { VoiceState } from './call';

/** Composition retains the existing Store paths without upward domain imports. */
export function storeViews(
  db: DatabasePort,
  clock: Clock,
  { digest, recallIndex }: { digest: Digest; recallIndex?: (() => RecallIndex) | undefined },
  records: Pick<
    Kernel,
    | 'matchRecords'
    | 'transaction'
    | 'removeSessionRecords'
    | 'removeSessionEvents'
    | 'removeSession'
  >,
  store: ReadStateStorePort &
    Parameters<typeof acceptRetrievedMessages>[0] & {
      workspace: Pick<Workspace, 'releaseArtifacts'>;
    },
) {
  const inbox = new InboxRows(db, store, (ids, time) => acceptRetrievedMessages(store, ids, time));
  const modelHistory = new ModelHistory(db, digest, clock);
  const messageRouting = new MessageRouting(db);
  const toolCallQueries = new ToolCallQueries(db, records);
  const conversation = new Conversations(db, clock);
  const deletion = new ConversationDeletion(db, records, conversation, store.workspace);
  const conversations = Object.assign(conversation, {
    unused: deletion.unused.bind(deletion),
    remove: deletion.remove.bind(deletion),
    inbox,
    // Without an index nothing can be searched by words.
    recall:
      recallIndex &&
      new Recall(
        {
          db,
          conversations: conversation,
          matchRecords: (id, predicate) => records.matchRecords(id, predicate),
        },
        recallIndex,
      ),
    modelHistory,
    voiceHistory: modelHistory.voiceHistory.bind(modelHistory),
    hasOwner: messageRouting.hasOwner.bind(messageRouting),
    taskOwners: messageRouting.taskOwners.bind(messageRouting),
  });
  const voice = Object.assign(new VoiceState(db, clock), {
    hasLiveCalls: toolCallQueries.hasLiveCalls.bind(toolCallQueries),
    activeTools: toolCallQueries.activeTools.bind(toolCallQueries),
  });
  return { inbox, modelHistory, messageRouting, toolCallQueries, conversations, voice };
}

export type StoreViews = ReturnType<typeof storeViews>;
