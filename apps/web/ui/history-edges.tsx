import { useCallback, useLayoutEffect, useRef } from 'react';
import type { RefObject, UIEvent } from 'react';
import { Button } from './button';
import type { Workspace } from './workspace';

type Edges = Workspace['edges'];

/** How close to the top, in pixels, reading starts to load older entries. */
const nearTop = 300;

const anchors = '[id^="transcript-"],[id^="tool-"],[id^="result-"]';

/**
 * Older entries arrive above what is being read. A message that is on screen is remembered with
 * its position, on every scroll, and put back there when the entries have arrived. Scrolling
 * during the read and growth at the end are therefore not counted. The browser's own anchoring
 * is off, so only this applies. The returned handler goes on the scrolling area; it also loads older entries near the top.
 */
export function useKeepPlace(
  viewport: RefObject<HTMLElement | null>,
  edges: Edges,
  first: string | undefined,
) {
  const loadingOlder = edges.loading === 'older';
  const anchor = useRef<{ element: Element | undefined; top: number; height: number }>(undefined);
  const waiting = useRef(false);
  const remember = useCallback(() => {
    const area = viewport.current;
    if (!area) return;
    const edge = area.getBoundingClientRect().top;
    const element = [...area.querySelectorAll(anchors)].find(
      (candidate) => candidate.getBoundingClientRect().bottom > edge + 1,
    );
    anchor.current = {
      element,
      top: element?.getBoundingClientRect().top ?? 0,
      height: area.scrollHeight,
    };
  }, [viewport]);
  useLayoutEffect(() => {
    const area = viewport.current;
    const saved = anchor.current;
    if (!waiting.current || !area || !saved) return;
    waiting.current = false;
    // A tool group that now starts earlier replaces its element. The height that came is the fallback.
    area.scrollTop += saved.element?.isConnected
      ? saved.element.getBoundingClientRect().top - saved.top
      : area.scrollHeight - saved.height;
    remember();
  }, [viewport, first, remember]);
  useLayoutEffect(() => {
    waiting.current = loadingOlder;
    if (loadingOlder) remember();
  }, [loadingOlder, remember]);
  return (event: UIEvent<HTMLElement>) => {
    remember();
    if (event.currentTarget.scrollTop < nearTop) edges.loadOlder();
  };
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
