import type { Clock, DatabasePort, Digest } from './contracts';
import type { Kernel } from './kernel';
import { Conversations } from './conversations';
import { InboxRows } from './inbox-rows';
import { ModelHistory } from './model-history';
import { MessageRouting } from './message-routing';
import { ToolCallQueries } from './tool-call';
import { VoiceState } from './call';

/** Composition retains the existing Store paths without upward domain imports. */
export function storeViews(
  db: DatabasePort,
  clock: Clock,
  digest: Digest,
  records: Pick<Kernel, 'matchRecords' | 'transaction'>,
) {
  const inbox = new InboxRows(db);
  const modelHistory = new ModelHistory(db, digest, clock);
  const messageRouting = new MessageRouting(db);
  const toolCallQueries = new ToolCallQueries(db, records);
  const conversations = Object.assign(new Conversations(db, clock), {
    inbox,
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
