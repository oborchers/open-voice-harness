import { useEffect, useRef, useState } from 'react';
import type { Artifact, ArtifactRange } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { follow as followed, hasFollowed } from './asked-places';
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
  /** When a sender asked for this passage. Then it is no change. */
  asked?: string;
  /** A change outside that passage, still to be seen once the passage has glowed. */
  pending?: ArtifactRange[];
  /** The marked change waits where it is and takes the view nowhere. */
  quiet?: boolean;
}

/** What stays once a mark has glowed. */
function after({ id, revision, asked, pending }: Shown): Shown {
  return { id, revision, ...(asked && { asked }), ...(pending && { marks: pending, quiet: true }) };
}

/** A passage that a sender asks for and this browser has not gone to. */
function askedFor(env: BrowserEnv, { id, data }: Artifact): Shown | undefined {
  const { time, range } = data.place ?? {};
  if (!time || !range || hasFollowed(env, id, time)) return undefined;
  const { revision, seenRevision = revision, lastEdits = [] } = data;
  const unseen =
    seenRevision < revision &&
    !lastEdits.every(({ start, end }) => start >= range.start && end <= range.end);
  return { id, revision, marks: [range], asked: time, ...(unseen && { pending: lastEdits }) };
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
  const touch = ({ target }: { target: EventTarget }) => {
    // The keys of a diagram are no reading on.
    if (!(target as Element).closest('[data-controls]')) reader.current.touched = true;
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
  const unconfirmed = !data.file && !shown.pending && (data.seenRevision ?? 0) < revision;
  const reported = useRef('');
  const tell = useRef(seen);
  const { asked } = shown;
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
      if (asked) followed(env, id, asked);
      if (unconfirmed && reported.current !== `${id}:${revision}`) {
        reported.current = `${id}:${revision}`;
        tell.current(id, revision);
      }
    };
    look();
    return env.every(lookEvery, look);
  }, [env, area, setShown, id, revision, marks, asked, waiting, unconfirmed]);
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
  const asking = askedFor(env, artifact);
  const [shown, setShown] = useState(() => asking ?? opened(artifact));
  if (id !== shown.id) setShown(asking ?? opened(artifact));
  else if (asking && asking.asked !== shown.asked) setShown(asking);
  else if (revision > shown.revision) setShown({ id, revision, marks: lastEdits ?? [] });
  const { marks, glowing, away } = shown;
  // A passage that was asked for is gone to even while the user reads on by hand.
  const { quiet } = shown;
  const asked = marks && !quiet ? shown.asked : undefined;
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
    if (asked) reader.current.scrolled = false;
    if (marks && !quiet && !reader.current.scrolled) latest.current();
  }, [marks, asked, quiet, reader]);
  useLook({ env, artifact, shown, setShown, area, seen });
  useEffect(
    () => (glowing ? env.later(() => setShown(after), markedFor) : undefined),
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
    asked: shown.asked,
    away: away && !glowing,
    follow,
    show: () => {
      follow();
      jump();
    },
  };
}
