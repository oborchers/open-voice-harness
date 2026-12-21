import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject, TouchEvent, UIEvent, WheelEvent } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { restMs, scrollRest } from '../state/scroll-rest';
import { focusTranscriptItem } from './message';
import type { Workspace } from './workspace';

type Edges = Workspace['edges'];

/** Pages read without a gesture while the messages do not fill the screen. */
const fillPages = 3;
/** Marks the button for older messages, which hands on its focus when it leaves. */
export const olderButton = 'data-older';
const scrollKeys = new Set(['ArrowUp', 'PageUp', 'Home', ' ']);

/**
 * Reads one page at a time and puts it in when the area is at rest. The reader has to move
 * again for the next one. The thread itself keeps the read message in its place.
 */
function useOlderRead(env: BrowserEnv, area: RefObject<HTMLElement | null>, edges: Edges) {
  const [rest] = useState(() => scrollRest(env.later));
  /** The reader did something that may scroll, since the last page went in. */
  const armed = useRef(false);
  const refocus = useRef(false);
  const { loadOlder } = edges;
  const load = useCallback(
    () =>
      loadOlder(async () => {
        await rest.rest();
        armed.current = false;
        refocus.current = !!area.current?.ownerDocument.activeElement?.hasAttribute(olderButton);
      }),
    [loadOlder, rest, area],
  );
  return { rest, armed, refocus, load };
}

/** Until the messages fill the screen there is nothing to scroll, so pages come by themselves. */
function useFillScreen(
  env: BrowserEnv,
  area: RefObject<HTMLElement | null>,
  edges: Edges,
  { conversation, first, load }: Shown & { load: () => void },
) {
  const filled = useRef({ conversation, pages: 0 });
  const wanted = edges.older && !edges.loading && !edges.failed;
  useEffect(() => {
    if (filled.current.conversation !== conversation) filled.current = { conversation, pages: 0 };
    if (!wanted) return;
    // The thread renders the messages after this effect.
    return env.later(() => {
      const shown = area.current;
      if (!shown?.clientHeight || shown.scrollHeight > shown.clientHeight) return;
      if (filled.current.pages >= fillPages) return;
      filled.current.pages++;
      load();
    }, restMs);
  }, [env, area, conversation, first, wanted, load]);
}

/** Whether the transcript is being added to above, which must not be read aloud. */
function useInserting(env: BrowserEnv, loading: boolean) {
  const [inserting, setInserting] = useState(false);
  useEffect(() => {
    if (loading) setInserting(true);
    else if (inserting) return env.later(() => setInserting(false), restMs);
  }, [env, loading, inserting]);
  return loading || inserting;
}

interface Shown {
  conversation: string | undefined;
  /** The first message shown, which changes when older ones arrive. */
  first: string | undefined;
}

/**
 * Loads older messages as the reader scrolls up to them. Only the reader's own movement counts:
 * a position that the page sets itself does not ask for more.
 */
export function useOlderMessages(
  env: BrowserEnv,
  area: RefObject<HTMLElement | null>,
  edges: Edges,
  shown: Shown,
) {
  const { rest, armed, refocus, load } = useOlderRead(env, area, edges);
  const position = useRef(0);
  const finger = useRef(0);
  const allowed = edges.older && !edges.loading && !edges.failed;
  const ask = () => {
    if (allowed && armed.current) load();
  };
  useFillScreen(env, area, edges, { ...shown, load });
  useEffect(() => {
    if (!refocus.current || edges.older) return;
    return env.later(() => {
      refocus.current = false;
      const item = area.current?.querySelector<HTMLElement>(
        '[id^="transcript-"],[id^="tool-"],[id^="result-"]',
      );
      if (item) focusTranscriptItem(item);
    }, restMs);
  }, [env, area, edges.older, shown.first, refocus]);
  const inserting = useInserting(env, edges.loading === 'older');
  const handlers = {
    onScroll(event: UIEvent<HTMLElement>) {
      const { scrollTop, clientHeight } = event.currentTarget;
      const up = scrollTop < position.current;
      position.current = scrollTop;
      rest.moved();
      // Within one screen of the start.
      if (up && scrollTop < clientHeight) ask();
    },
    onWheel(event: WheelEvent<HTMLElement>) {
      rest.moved();
      if (event.deltaY >= 0) return;
      armed.current = true;
      // At the very top a wheel moves nothing, so no scroll follows.
      if (event.currentTarget.scrollTop <= 0) ask();
    },
    onTouchStart(event: TouchEvent<HTMLElement>) {
      armed.current = true;
      finger.current = event.touches[0]?.clientY ?? 0;
      rest.touch(true);
    },
    onTouchMove(event: TouchEvent<HTMLElement>) {
      const y = event.touches[0]?.clientY ?? 0;
      if (y > finger.current && event.currentTarget.scrollTop <= 0) ask();
      finger.current = y;
    },
    onTouchEnd(event: TouchEvent<HTMLElement>) {
      if (!event.touches.length) rest.touch(false);
    },
    onTouchCancel(event: TouchEvent<HTMLElement>) {
      if (!event.touches.length) rest.touch(false);
    },
    // Dragging the scroll bar begins with a pointer on the area.
    onPointerDown() {
      armed.current = true;
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (scrollKeys.has(event.key)) armed.current = true;
    },
  };
  return { handlers, load, inserting };
}
