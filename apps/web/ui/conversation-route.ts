import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import {
  conversationAt,
  conversationPath,
  coversWorkingView,
  isConversationId,
} from '../platform/paths';
import type { HistoryTarget } from './history';

type Route = BrowserEnv['route'];
type Mode = 'push' | 'replace';
interface Shown {
  /** The ID in the address, readable or not. */
  id: string | undefined;
  target: HistoryTarget | undefined;
}

function read(route: Route): Shown {
  const target = route.data() as HistoryTarget | undefined;
  return { id: conversationAt(route.path()), target: target?.from ? target : undefined };
}

const same = (a: Shown, b: Shown) =>
  a.id === b.id && a.target?.from === b.target?.from && a.target?.sequence === b.target?.sequence;

/**
 * The conversation in view and its address. A visit, a reload and the back and forward
 * buttons only restore the view; they open no call and change no rights. Settings and the canvas
 * keep it.
 */
export function useConversationRoute(route: Route) {
  const [shown, setShown] = useState<Shown>(() => read(route));
  const current = useRef(shown);
  const show = useCallback(
    (id: string | undefined, mode: Mode = 'push', target?: HistoryTarget) => {
      current.current = { id, target };
      setShown(current.current);
      route.view(id ? conversationPath(id) : '/', mode, target);
    },
    [route],
  );
  useEffect(
    () =>
      route.watch(() => {
        if (coversWorkingView(route.path())) return;
        const next = read(route);
        if (same(next, current.current)) return;
        current.current = next;
        setShown(next);
      }),
    [route],
  );
  const id = shown.id !== undefined && isConversationId(shown.id) ? shown.id : undefined;
  return {
    viewed: id,
    /** An address that names no readable conversation. Nothing is asked of the server for it. */
    unreadable: shown.id !== undefined && id === undefined,
    target: shown.target,
    show,
    showing: () => current.current.id,
  };
}
