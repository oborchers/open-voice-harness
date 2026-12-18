import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { Button } from './button';
import type { Workspace } from './workspace';

type Edges = Workspace['edges'];

/** How close to the top, in pixels, reading starts to load older entries. */
export const nearTop = 300;

/**
 * Older entries arrive above what is being read. Scrolling is kept at the same message by
 * adding the height that arrived. The browser's own anchoring is off, so only this applies.
 */
export function useKeepPlace(
  viewport: RefObject<HTMLElement | null>,
  loadingOlder: boolean,
  first: string | undefined,
) {
  const before = useRef<{ height: number; top: number }>(undefined);
  useLayoutEffect(() => {
    const area = viewport.current;
    const saved = before.current;
    before.current = undefined;
    if (area && saved) area.scrollTop = saved.top + (area.scrollHeight - saved.height);
  }, [viewport, first]);
  useLayoutEffect(() => {
    const area = viewport.current;
    before.current =
      loadingOlder && area ? { height: area.scrollHeight, top: area.scrollTop } : undefined;
  }, [viewport, loadingOlder]);
}

function Retry({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-1 self-center">
      <p role="status" className="text-sm text-muted">
        {message}
      </p>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

/** The first thing in the transcript while older entries exist. It keeps its place in every state. */
export function EarlierMessages({ edges }: { edges: Edges }) {
  if (!edges.older) return null;
  if (edges.failed === 'older')
    return <Retry message="Couldn’t load earlier messages." retry={edges.loadOlder} />;
  const loading = edges.loading === 'older';
  return (
    <Button
      variant="ghost"
      className="self-center"
      aria-disabled={loading}
      onClick={() => !loading && edges.loadOlder()}
    >
      {loading ? 'Loading earlier messages…' : 'Earlier messages'}
    </Button>
  );
}

/** After a search result or a link the newest entries can lie beyond the window. */
export function NewerMessages({ edges }: { edges: Edges }) {
  if (!edges.newer) return null;
  if (edges.failed === 'newer')
    return <Retry message="Couldn’t load newer messages." retry={edges.loadNewer} />;
  const loading = edges.loading === 'newer';
  return (
    <div className="flex flex-wrap justify-center gap-2">
      <Button variant="ghost" aria-disabled={loading} onClick={() => !loading && edges.loadNewer()}>
        {loading ? 'Loading newer messages…' : 'Newer messages'}
      </Button>
      <Button variant="ghost" onClick={edges.latest}>
        Latest messages
      </Button>
    </div>
  );
}
