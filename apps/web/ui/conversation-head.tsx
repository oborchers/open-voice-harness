import { ConversationDetails } from './conversation-usage';
import type { HomeAuth } from './home';
import type { Ports } from './hooks';
import type { Workspace } from './workspace';

/** The name of the conversation, where its history begins. */
export function ConversationHead({
  ports,
  ws,
  auth,
  activeConversation,
}: {
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  activeConversation: string | undefined;
}) {
  const { viewed } = ws;
  if (!viewed) return null;
  return (
    <div className="flex items-start justify-between gap-3">
      <h1 className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{ws.title}</h1>
      {auth && auth !== 'signed-out' && (
        <ConversationDetails
          key={`usage:${viewed}`}
          ports={ports}
          id={viewed}
          calling={activeConversation === viewed}
          revision={ws.callStatusRevision}
        />
      )}
    </div>
  );
}
