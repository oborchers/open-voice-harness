import { useEffect, useState } from 'react';
import type { Ports } from './hooks';

/** How long an action can be taken back. */
const undoWindowMs = 10_000;

/**
 * Holds what can be taken back until the time is up. The time starts when the offer appears, so
 * drop an open offer before the next one, or the new one gets only the rest.
 */
export function useUndoWindow<T>(later: Ports['env']['later']) {
  const [offer, setOffer] = useState<T>();
  const open = offer !== undefined;
  useEffect(() => {
    if (!open) return;
    return later(() => setOffer(undefined), undoWindowMs);
  }, [open, later]);
  return [offer, setOffer] as const;
}
