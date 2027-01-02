/** What the call talks about: the screen follows it, and says which approval it shows. */
import { useEffect, useRef } from 'react';
import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';
import type { CanvasPresent, Decision, FolderEvent } from '@ovh/core/contracts';
import type { Api } from '../../platform/api-types';
import type { BrowserEnv } from '../../platform/browser';
import { typing } from '../../platform/typing';

const presentedKey = ['canvas-presented'];

export interface Presented {
  /** The event that brought it, so that the same one moves nothing twice. */
  seq: number;
  ref: string;
  only?: string | undefined;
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

/**
 * Runs once for each new thing of a running call. While the user writes, nothing moves and the
 * thing is left alone.
 */
export function useFollowCall(follow: ((value: Presented) => void) | undefined): void {
  const presented = usePresented();
  const handled = useRef<number>(undefined);
  useEffect(() => {
    if (!follow || !presented || handled.current === presented.seq) return;
    handled.current = presented.seq;
    if (!typing()) follow(presented);
  }, [follow, presented]);
}

/** Says that the card of an approval is open on a visible page, and when it no longer is. */
export function useShownReport(
  { api, env }: { api: Api; env: BrowserEnv },
  decision: Decision | undefined,
): void {
  const id = decision?.content.approval ? decision.id : undefined;
  const revision = decision?.revision;
  useEffect(() => {
    if (!id || !revision) return;
    // A lost report only means that the voice reads the approval aloud.
    const report = (visible: boolean) =>
      void api.shownDecision(id, { revision, visible }).catch(() => {});
    const now = () => report(env.pageVisible());
    now();
    const stop = env.watchPage(now);
    return () => {
      stop();
      report(false);
    };
  }, [api, env, id, revision]);
}
