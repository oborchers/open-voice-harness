import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { canvasPath, isCanvasPath } from '../../platform/paths';
import type { Ports } from '../hooks';
import { settingsQueries } from '../settings-queries';

/**
 * Whether the canvas is on screen and whether there is one. With the preview on, a fresh start
 * of the app opens it. With the preview off, its address leads back to the conversations.
 */
export function useCanvas({ api, env }: Ports, { ready }: { ready: boolean }) {
  const { route } = env;
  const path = useSyncExternalStore(route.watch, route.path);
  const preview = useQuery({ ...settingsQueries.canvasPreview(api), enabled: ready });
  const enabled = preview.data?.enabled;
  const shown = isCanvasPath(path) && enabled !== false;
  // Only the address the app was opened with counts; "New conversation" stays a start page.
  const fresh = useRef(route.path() === '/');
  useEffect(() => {
    if (enabled === undefined) return;
    if (fresh.current && enabled && route.path() === '/') route.replace(canvasPath);
    else if (!enabled && isCanvasPath(route.path())) route.home();
    fresh.current = false;
  }, [enabled, route]);
  return {
    shown,
    /** True once the server said that there is a canvas, so its data may be read. */
    ready: enabled === true,
    open: enabled ? () => route.go(canvasPath) : undefined,
    leave: () => route.home(),
  };
}
