import { useEffect, useRef, useState } from 'react';
import type { Artifact, ArtifactRange } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { bringIntoView, changedBlock, lookAt } from './change-view';

const markedFor = 4000;
/** Nothing tells that a cover went away, so a change that waits is looked for in turns. */
const lookEvery = 250;

/** The text on this screen and the change it has not let go of yet. */
interface Shown {
  id: string;
  revision: number;
  marks?: ArtifactRange[] | undefined;
  /** It was in sight, so it glows and then goes away. */
  glowing?: boolean;
  /** It waits outside the visible part of the text. */
  away?: boolean;
}

/** A text opens with the last change that was never in sight. One never shown opens at its top. */
function opened({ id, data }: Artifact): Shown {
  const { revision, seenRevision, lastEdits } = data;
  const unseen = seenRevision !== undefined && seenRevision < revision;
  return { id, revision, ...(unseen && { marks: lastEdits ?? [] }) };
}

/**
 * Whether the user scrolled this text by hand. Only the gesture tells that apart from a jump of
 * OVH, which scrolls as well.
 */
function useReader(id: string) {
  const reader = useRef({ id, touched: false, scrolled: false });
  // Another text starts at its top, untouched.
  if (reader.current.id !== id) reader.current = { id, touched: false, scrolled: false };
  const touch = () => {
    reader.current.touched = true;
  };
  return {
    reader,
    handlers: {
      onWheel: touch,
      onTouchStart: touch,
      onPointerDown: touch,
      onKeyDown: touch,
      onScroll: () => {
        if (reader.current.touched) reader.current.scrolled = true;
      },
    },
  };
}

/** Lets a change go once it was in sight, and tells the server which version that was. */
function useLook({
  env,
  artifact: { data },
  shown,
  setShown,
  area,
  seen,
}: {
  env: BrowserEnv;
  artifact: Artifact;
  shown: Shown;
  setShown: (next: (now: Shown) => Shown) => void;
  area: { current: HTMLDivElement | null };
  seen: (id: string, revision: number) => void;
}) {
  const { id, revision, marks, glowing } = shown;
  const waiting = !!marks && !glowing;
  const unconfirmed = !data.file && (data.seenRevision ?? 0) < revision;
  const reported = useRef('');
  const tell = useRef(seen);
  useEffect(() => {
    tell.current = seen;
  });
  useEffect(() => {
    if (!waiting && !unconfirmed) return;
    const look = () => {
      const view = area.current;
      if (!view || !env.pageVisible()) return;
      const found = lookAt(view, marks ? changedBlock(view) : view);
      const away = found === 'away';
      if (waiting) setShown((now) => (!!now.away === away ? now : { ...now, away }));
      if (found !== 'in sight') return;
      if (waiting) setShown((now) => ({ ...now, glowing: true, away: false }));
      if (unconfirmed && reported.current !== `${id}:${revision}`) {
        reported.current = `${id}:${revision}`;
        tell.current(id, revision);
      }
    };
    look();
    return env.every(lookEvery, look);
  }, [env, area, setShown, id, revision, marks, waiting, unconfirmed]);
}

/**
 * The last change of the shown text, until the user has had it in sight. It comes into view by
 * itself, except while the user reads on by hand.
 */
export function useFreshChange(
  env: BrowserEnv,
  artifact: Artifact,
  seen: (id: string, revision: number) => void,
) {
  const { id, data } = artifact;
  const { revision, lastEdits } = data;
  const [shown, setShown] = useState(() => opened(artifact));
  if (id !== shown.id) setShown(opened(artifact));
  else if (revision > shown.revision) setShown({ id, revision, marks: lastEdits ?? [] });
  const { marks, glowing, away } = shown;
  /** The scrolling area of the text. */
  const area = useRef<HTMLDivElement>(null);
  const { reader, handlers } = useReader(id);
  const jump = () => {
    const view = area.current;
    if (!view) return;
    reader.current.touched = false;
    bringIntoView(view, changedBlock(view));
  };
  const latest = useRef(jump);
  useEffect(() => {
    latest.current = jump;
  });
  useEffect(() => {
    if (marks && !reader.current.scrolled) latest.current();
  }, [marks, reader]);
  useLook({ env, artifact, shown, setShown, area, seen });
  useEffect(
    () =>
      glowing
        ? env.later(() => setShown(({ id, revision }) => ({ id, revision })), markedFor)
        : undefined,
    [env, glowing, marks],
  );
  /** The user asked to be taken to the change, so earlier reading by hand no longer counts. */
  const follow = () => {
    reader.current.scrolled = false;
  };
  return {
    area,
    handlers,
    marks,
    glowing,
    away: away && !glowing,
    follow,
    show: () => {
      follow();
      jump();
    },
  };
}
