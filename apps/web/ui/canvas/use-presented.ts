/** What the call talks about: the screen follows it, and says which approval it shows. */
import { useEffect, useRef } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { CanvasPresent, Decision, FolderEvent } from '@ovh/core/contracts';
import type { Api } from '../../platform/api-types';
import type { BrowserEnv } from '../../platform/browser';
import { typing } from '../../platform/typing';
import { dragging } from './use-drag';

const presentedKey = ['canvas-presented'];
/** An open card says so again this often; the server forgets one that it no longer hears of. */
const heartbeatMs = 15_000;

export interface Presented {
  /** The event that brought it, so that the same one moves nothing twice. */
  seq: number;
  ref: string;
  only?: string | undefined;
  /** The canvas has shown it, so coming back to the canvas does not show it again. */
  followed?: boolean;
}

/** Keeps the latest thing that the call put on its screen. */
export function notePresented(client: QueryClient, { seq, data }: FolderEvent): void {
  const { screen, ref, only } = data as unknown as CanvasPresent;
  if (screen === 'call' && ref) client.setQueryData<Presented>(presentedKey, { seq, ref, only });
}

function usePresented(): Presented | undefined {
  return useQuery<Presented>({
    queryKey: presentedKey,
    queryFn: skipToken,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
}

/** A call that ended leaves nothing behind for the next one. */
export function forgetPresented(client: QueryClient): void {
  client.removeQueries({ queryKey: presentedKey });
}

/**
 * Runs once for each new thing of a running call. While the user writes or drags, nothing moves
 * and the thing is left alone. `shows` is the view that puts it on screen, once and for good.
 */
export function useFollowCall(
  follow: ((value: Presented) => void) | undefined,
  shows = false,
): void {
  const client = useQueryClient();
  const presented = usePresented();
  const handled = useRef<number>(undefined);
  // A text that was started while the canvas was out of sight takes nobody there later.
  const before = useRef(presented?.ref.startsWith('art_') ? presented.seq : undefined);
  useEffect(() => {
    if (!follow || !presented || presented.followed || handled.current === presented.seq) return;
    if (before.current === presented.seq) return;
    handled.current = presented.seq;
    if (!typing() && !dragging()) follow(presented);
    if (shows) client.setQueryData<Presented>(presentedKey, { ...presented, followed: true });
  }, [client, follow, presented, shows]);
}

/**
 * Says which card is open on a visible page, and when it no longer is. The voice takes it as
 * shown: an approval on it needs no reading aloud. A card out of `sight`, as while the user looks
 * from afar, shows nothing.
 */
export function useShownReport(
  { api, env }: { api: Api; env: BrowserEnv },
  decision: Decision,
  sight = true,
): void {
  const { id, revision } = decision;
  useEffect(() => {
    // A lost report only means that the voice shows or reads it again.
    const report = (visible: boolean) =>
      void api.shownDecision(id, { revision, visible }).catch(() => {});
    const now = () => report(sight && env.pageVisible());
    now();
    const stop = env.watchPage(now);
    const beat = env.every(heartbeatMs, now);
    return () => {
      beat();
      stop();
      report(false);
    };
  }, [api, env, id, revision, sight]);
}
