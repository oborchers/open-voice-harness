import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import type { EventChannel } from '../platform/events';

/** A shorter interruption would only make the line flash. */
const graceMs = 2000;

export interface Connection {
  /** Set while the event channel is missing. The network status only words it. */
  lost: 'offline' | 'unreachable' | undefined;
  retry: () => void;
}

export function useConnection(env: BrowserEnv) {
  const [down, setDown] = useState(false);
  const [online, setOnline] = useState(() => env.online());
  const channel = useRef<EventChannel>(undefined);
  const pending = useRef<() => void>(undefined);
  const settle = useCallback(() => {
    pending.current?.();
    pending.current = undefined;
  }, []);
  const report = useCallback(
    (live: boolean) => {
      if (!live) pending.current ??= env.later(() => setDown(true), graceMs);
      else {
        settle();
        setDown(false);
      }
    },
    [env, settle],
  );
  const retry = useCallback(() => {
    setOnline(env.online());
    channel.current?.retry?.();
  }, [env]);
  useEffect(
    () =>
      env.watchPage(() => {
        setOnline(env.online());
        // Returning to the app must not trust a stream that may have died while it was frozen.
        if (env.pageVisible()) channel.current?.retry?.();
      }),
    [env],
  );
  useEffect(() => settle, [settle]);
  const lost: Connection['lost'] = down ? (online ? 'unreachable' : 'offline') : undefined;
  return { lost, retry, report, channel };
}
