import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import type { CloseLayer } from '../platform/layers';

export const LayerContext = createContext<BrowserEnv['route']['layer'] | undefined>(undefined);

/** Lets Back close this layer while it is shown. */
export function useLayer(close: CloseLayer, shown = true, entry = true): void {
  const add = useContext(LayerContext);
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (shown) return add?.(() => latest.current(), entry);
    return undefined;
  }, [add, shown, entry]);
}

/** A menu or popover: it takes no history entry and closes when Back changes the view. */
export function useMenuLayer() {
  const [open, setOpen] = useState(false);
  useLayer(() => setOpen(false), open, false);
  return { open, onOpenChange: setOpen };
}
