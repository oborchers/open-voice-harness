import { useEffect, useRef, useState } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { SessionState } from '../state/session';
import type { History } from './history';
import type { Ports } from './hooks';
import { hasFollowed } from './asked-places';
import { useStep } from './use-step';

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
  /** The history read of the conversation in view, with the open text it returned. */
  history: History | undefined;
  /** Keeps an answer for a conversation that the event stream does not report on. */
  keep: (artifact: Artifact) => void;
  /** Drops a deleted text from a conversation that no event reports on. */
  forget: (artifactId: string) => void;
}

/**
 * A page that was open before the app loaded waits for a tap: one that never ends would
 * freeze the app again after every reload. It is the open one of the first conversation read.
 */
function useHeldPage(viewed: string | undefined, known: boolean, open: string | undefined) {
  // `undefined` until a conversation was read, `null` once nothing is held.
  const [held, setHeld] = useState<{ conversation: string; id: string } | null>();
  // Set while rendering, so a held page never reaches the screen.
  if (held === undefined && known) setHeld(open ? { conversation: viewed!, id: open } : null);
  else if (held && known && held.conversation === viewed && held.id !== open) setHeld(null);
  return { id: held?.id, release: () => setHeld(null) };
}

/** A late answer never brings back a text that was closed or replaced meanwhile. */
function useKeepShown(shown: Artifact | undefined, keep: (answer: Artifact) => void) {
  const latest = useRef(shown);
  useEffect(() => {
    latest.current = shown;
  });
  return (answer: Artifact) => {
    const now = latest.current;
    if (now?.id === answer.id && now.data.revision === answer.data.revision) keep(answer);
  };
}

/** Tells the server which version was in sight. A failure is silent: the change shows once more. */
function useSeen(api: Ports['api'], keep: (answer: Artifact) => void) {
  return (id: string, revision: number) => {
    api.artifact(id, { action: 'seen', revision }).then(keep, () => undefined);
  };
}

/**
 * Whether the shown text came up because a sender asked for a passage. Then only that part was
 * meant to be seen, so it does not count as read.
 */
function useShownForPassage(env: Ports['env'], shown: Artifact | undefined): boolean {
  const [asked, setAsked] = useState<string>();
  // A further version of the text counts as read again.
  const version = shown && `${shown.id}@${shown.data.revision}`;
  const { time, range } = shown?.data.place ?? {};
  const fresh = !!shown && !!time && !!range && !hasFollowed(env, shown.id, time);
  if (fresh && asked !== version) setAsked(version);
  else if (asked && asked !== version) setAsked(undefined);
  return !!asked && asked === version;
}

/**
 * The open text of the conversation in view. The server holds whether it is open, so every
 * device agrees. A close is shown at once and taken back only if the server refuses it.
 */
export function useArtifact(
  { api, env }: Pick<Ports, 'api' | 'env'>,
  session: SessionState,
  { viewed, history, keep, forget }: ViewedText,
) {
  const held = viewedArtifact(session, viewed, history?.artifact);
  const [closing, setClosing] = useState<string>();
  const [failed, setFailed] = useState<'open' | 'close' | 'undo' | 'delete' | 'step'>();
  const [rendered, setRendered] = useState<string>();
  const reported = held?.state === 'open' ? held : undefined;
  const keepShown = useKeepShown(reported, keep);
  const seen = useSeen(api, keepShown);
  const steps = useStep(api, reported, keepShown, () => setFailed('step'));
  const passage = useShownForPassage(env, reported);
  useEffect(() => {
    if (closing && closing !== reported?.id) setClosing(undefined);
  }, [closing, reported]);
  // Opened again, a file counts as read only once it is drawn again.
  const drawn = reported?.id === closing ? undefined : reported?.id;
  useEffect(() => {
    setRendered((value) => (value === drawn ? value : undefined));
  }, [drawn]);
  const known = !!viewed && (history?.failed === false || viewed === session.conversationId);
  const page = useHeldPage(viewed, known, drawn);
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
    seen,
    steps,
    /** The shown text came up at a passage that a sender asked for. */
    passage,
    held: page.id,
    start: page.release,
    /** Opens a text of any conversation, before the view goes there. */
    reveal: (id: string) => {
      setFailed(undefined);
      page.release();
      return api.artifact(id, { action: 'open' }).then(
        () => undefined,
        () => setFailed('open'),
      );
    },
    show: (id: string) => {
      setClosing(undefined);
      page.release();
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
