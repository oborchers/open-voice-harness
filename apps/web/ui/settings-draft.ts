import { useState } from 'react';

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * A form holds only what was edited. An untouched field follows the saved value, and an
 * edited one survives a change made elsewhere until it matches what is saved.
 */
export function useDraft<T extends object>(saved: T) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const entries = Object.entries(edits) as [keyof T, unknown][];
  const kept = entries.filter(([key, value]) => !same(value, saved[key]));
  if (kept.length < entries.length) setEdits(Object.fromEntries(kept) as Partial<T>);
  return {
    value: { ...saved, ...Object.fromEntries(kept) } as T,
    dirty: kept.length > 0,
    change: (patch: Partial<T>) => setEdits((prior) => ({ ...prior, ...patch })),
    reset: () => setEdits({}),
  };
}

/** A field for typing a value of one's own stays open until that value is the saved one. */
export function useCustomEntry(saved: string | undefined) {
  const [entry, setEntry] = useState<{ sent?: string }>();
  if (entry?.sent !== undefined && entry.sent === saved) setEntry(undefined);
  return {
    open: entry !== undefined,
    show: (open: boolean) => setEntry(open ? {} : undefined),
    send: (value: string) => setEntry({ sent: value }),
  };
}
