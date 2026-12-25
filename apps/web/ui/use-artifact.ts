import { useEffect, useState } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { SessionState } from '../state/session';
import type { Ports } from './hooks';

/**
 * Only the selected conversation is reported live. Another one in view shows what its history
 * read returned, so nothing of either appears in the other.
 */
function viewedArtifact(
  { conversationId, artifact }: SessionState,
  viewed: string | undefined,
  read: Artifact | undefined,
): Artifact | undefined {
  return viewed && viewed === conversationId ? artifact : read;
}

export interface ViewedText {
  viewed: string | undefined;
  /** The open text as the history read of the conversation in view returned it. */
  read: Artifact | undefined;
  /** Keeps an answer for a conversation that the event stream does not report on. */
  keep: (artifact: Artifact) => void;
  /** Drops a deleted text from a conversation that no event reports on. */
  forget: (artifactId: string) => void;
}

/**
 * The open text of the conversation in view. The server holds whether it is open, so every
 * device agrees. A close is shown at once and taken back only if the server refuses it.
 */
export function useArtifact(
  { api }: Pick<Ports, 'api'>,
  session: SessionState,
  { viewed, read, keep, forget }: ViewedText,
) {
  const held = viewedArtifact(session, viewed, read);
  const [closing, setClosing] = useState<string>();
  const [failed, setFailed] = useState<'open' | 'close' | 'undo' | 'delete'>();
  const [rendered, setRendered] = useState<string>();
  const [paged, setPaged] = useState<{ id: string; sheet: boolean }>();
  const reported = held?.state === 'open' ? held : undefined;
  useEffect(() => {
    if (closing && closing !== reported?.id) setClosing(undefined);
  }, [closing, reported]);
  // Opened again, a file counts as read only once it is drawn again, and runs no page unasked.
  const drawn = reported?.id === closing ? undefined : reported?.id;
  useEffect(() => {
    setRendered((value) => (value === drawn ? value : undefined));
    setPaged((value) => (value && value.id === drawn ? value : undefined));
  }, [drawn]);
  const change = (id: string, action: 'open' | 'close') => {
    setFailed(undefined);
    api.artifact(id, { action }).then(keep, () => {
      setClosing(undefined);
      setFailed(action);
    });
  };
  return {
    open: reported?.id === closing ? undefined : reported,
    failed,
    /** The file artifact whose content was drawn on this screen. */
    rendered,
    markRendered: setRendered,
    paged,
    setPaged,
    /** Opens a text of any conversation, before the view goes there. */
    reveal: (id: string) => {
      setFailed(undefined);
      return api.artifact(id, { action: 'open' }).then(
        () => undefined,
        () => setFailed('open'),
      );
    },
    show: (id: string) => {
      setClosing(undefined);
      change(id, 'open');
    },
    close: (id: string) => {
      setClosing(id);
      change(id, 'close');
    },
    remove: (id: string) => {
      setFailed(undefined);
      api.deleteArtifact(id).then(
        () => {
          setClosing(id);
          if (viewed !== session.conversationId) forget(id);
        },
        () => setFailed('delete'),
      );
    },
    /** Takes back the change to the shown revision, never one that arrived after it. */
    undo: ({ id, data }: Artifact) => {
      setFailed(undefined);
      api.artifact(id, { action: 'undo', revision: data.revision }).then(keep, () => {
        setFailed('undo');
      });
    },
  };
}
