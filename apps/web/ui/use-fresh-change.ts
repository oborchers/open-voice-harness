import { useEffect, useRef, useState } from 'react';
import type { ArtifactData, ArtifactRange } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';

const markedFor = 4000;

/**
 * The change that arrived while the text was on screen, for a moment. A text that appears, and
 * the same revision read again, mark nothing.
 */
export function useFreshChange(env: BrowserEnv, { revision, lastEdits }: ArtifactData) {
  const [seen, setSeen] = useState<{ revision: number; marks?: ArtifactRange[] | undefined }>({
    revision,
  });
  if (revision > seen.revision) setSeen({ revision, marks: lastEdits ?? [] });
  const { marks } = seen;
  useEffect(
    () => marks && env.later(() => setSeen((now) => ({ revision: now.revision })), markedFor),
    [env, marks],
  );
  /** The scrolling area of the text. The first change comes into view. */
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = area.current;
    const first = marks && view?.querySelector('[data-changed]');
    if (!view || !first) return;
    const outer = view.getBoundingClientRect();
    const inner = first.getBoundingClientRect();
    if (inner.top < outer.top || inner.bottom > outer.bottom)
      view.scrollTop += inner.top - outer.top - outer.height / 4;
  }, [marks]);
  return { marks, area };
}
