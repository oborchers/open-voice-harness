import { useQuery } from '@tanstack/react-query';
import type { ArtifactSummary } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { SessionState } from '../state/session';
import type { Ports } from './hooks';
import { useArtifact, type ViewedText } from './use-artifact';

export interface ConversationTexts {
  /** `undefined` until the first read answered. The last written one comes first. */
  list: ArtifactSummary[] | undefined;
  failed: boolean;
  refresh: () => void;
}

/** The texts of the conversation in view. Events read them again. */
function useConversationTexts(
  api: Api,
  conversation: string | undefined,
  enabled: boolean,
): ConversationTexts {
  const query = useQuery({
    queryKey: ['texts', conversation],
    queryFn: ({ signal }) => api.conversationArtifacts(conversation!, signal),
    enabled: enabled && !!conversation,
    // Another conversation reports no events, so coming back to it reads again. The hook stays
    // mounted across that change, and only a stale entry is read again then.
    staleTime: 0,
    select: ({ artifacts }) => artifacts,
  });
  return { list: query.data, failed: query.isError, refresh: () => void query.refetch() };
}

/** The open text of the conversation in view and the list of all of them. */
export function useShownTexts(
  ports: Pick<Ports, 'api' | 'env'>,
  session: SessionState,
  /** The conversation in view, with what its own history read returned. */
  held: ViewedText,
  enabled: boolean,
) {
  const texts = useConversationTexts(ports.api, held.viewed, enabled);
  // Another conversation than the selected one reports no events.
  const forget = (artifactId: string) => {
    held.forget(artifactId);
    texts.refresh();
  };
  const artifact = useArtifact(ports, session, { ...held, forget });
  return { artifact, texts };
}
