import { useState } from 'react';
import { untouched, type Layout } from './bench-layout';

function without<T>(all: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
}

/**
 * Which question lies on the workbench and how its parts were laid out. It is kept with the
 * drafts, so leaving the canvas loses neither.
 */
export function useBenchStore() {
  const [on, setOn] = useState<string>();
  const [layouts, setLayouts] = useState<Record<string, Layout>>({});
  return {
    on: (id: string) => on === id,
    layout: (id: string) => layouts[id] ?? untouched,
    change: (id: string, next: (layout: Layout) => Layout) =>
      setLayouts((all) => ({ ...all, [id]: next(all[id] ?? untouched) })),
    /** Takes the question apart, or puts the card together again. */
    show: (id: string, bench: boolean) => setOn(bench ? id : undefined),
    /** The question is answered: nothing of its layout is kept. */
    forget: (id: string) => {
      setOn((current) => (current === id ? undefined : current));
      setLayouts((all) => without(all, id));
    },
  };
}
export type BenchStore = ReturnType<typeof useBenchStore>;
