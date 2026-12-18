import { useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import type { useActiveCall } from './active-call';
import { CallFullscreen } from './call-fullscreen';
import type { DockModel } from './dock-state';
import type { Workspace } from './workspace';

/**
 * The full screen call is a view of the same call, so opening and closing it never touches the
 * connection. It closes by itself when the call ends, and focus returns to its header button.
 */
function useFullscreen(present: boolean) {
  const [shown, setShown] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const open = shown && present;
  useEffect(() => {
    if (!present) setShown(false);
  }, [present]);
  useEffect(() => {
    if (open) back.current?.focus();
  }, [open]);
  return {
    open,
    button,
    back,
    show: () => setShown(true),
    hide: () => {
      setShown(false);
      // The header button is inert while the page is open, so focus waits for the next frame.
      requestAnimationFrame(() => button.current?.focus());
    },
  };
}

/** The header button and the page of the full screen call. Both exist only while a call does. */
export function useFullscreenCall({
  model,
  status,
  ws,
  env,
  end,
}: {
  model: DockModel | null;
  status: ReturnType<typeof useActiveCall>;
  ws: Workspace;
  env: BrowserEnv;
  end: () => void;
}) {
  const full = useFullscreen(model !== null);
  return {
    /** The header button. */
    fullscreen: model ? { open: full.show, button: full.button } : undefined,
    /** The page, above the workspace. */
    fullscreenView: model && full.open && (
      <CallFullscreen
        model={model}
        status={status}
        ws={ws}
        env={env}
        end={end}
        back={full.hide}
        backRef={full.back}
      />
    ),
    fullscreenOpen: full.open,
  };
}
