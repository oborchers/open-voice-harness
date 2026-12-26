import { useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { cn } from './cn';
import { Skeleton } from './skeleton';

/** The address of the bytes of one file, with the type that the player needs to know. */
function useSource(env: BrowserEnv, load: () => Promise<Blob>, mediaType: string) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const source = useRef(load);
  source.current = load;
  useEffect(() => {
    let current = true;
    let release: (() => void) | undefined;
    setFailed(false);
    source.current().then(
      (file) => {
        if (!current) return;
        const made = env.preview(new Blob([file], { type: mediaType }));
        release = made.release;
        setUrl(made.url);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
      release?.();
    };
  }, [env, mediaType, attempt]);
  return { url, failed, retry: () => setAttempt((value) => value + 1) };
}

/** Playback stops when a call starts and does not start by itself afterwards. */
function usePausedInCall(inCall: boolean) {
  const player = useRef<HTMLMediaElement>(null);
  useEffect(() => {
    if (inCall) player.current?.pause();
  }, [inCall]);
  return {
    ref: (element: HTMLMediaElement | null) => {
      player.current = element;
    },
    // The keys of a keyboard or headset start it past the locked controls.
    onPlay: () => {
      if (inCall) player.current!.pause();
    },
  };
}

/**
 * An audio or video file in the browser's own player. It never starts by itself and cannot be
 * started during a call.
 */
export function MediaView({
  env,
  load,
  name,
  mediaType,
  address,
  inCall,
  shown,
}: {
  env: BrowserEnv;
  load: () => Promise<Blob>;
  name: string;
  mediaType: string;
  /** Where the browser downloads the file. */
  address: string;
  inCall: boolean;
  /** The player of the file is on screen. */
  shown: () => void;
}) {
  const { url, failed, retry } = useSource(env, load, mediaType);
  const [unplayable, setUnplayable] = useState(false);
  const player = usePausedInCall(inCall);
  if (failed)
    return (
      <div role="alert" className="flex flex-1 flex-col items-start gap-2 px-4 py-3 text-sm">
        Couldn’t show the file.
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  if (unplayable)
    return (
      <div role="alert" className="flex flex-1 flex-col items-start gap-2 px-4 py-3 text-sm">
        This browser can’t play the file.
        <a href={address} download={name} className="inline-flex min-h-11 items-center underline">
          Download
        </a>
      </div>
    );
  const Player = mediaType.startsWith('video/') ? 'video' : 'audio';
  return (
    <div className="sheet-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3">
      <div
        inert={inCall}
        className={cn(
          'grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] place-items-center',
          inCall && 'opacity-50',
        )}
      >
        {url === undefined ? (
          <Skeleton className="w-40" />
        ) : (
          <Player
            {...player}
            src={url}
            aria-label={name}
            controls
            preload="metadata"
            {...(Player === 'video' && { playsInline: true })}
            className={cn('max-h-full w-full max-w-3xl', Player === 'video' && 'min-h-0')}
            onLoadedMetadata={shown}
            onError={() => setUnplayable(true)}
          />
        )}
      </div>
      {/* The line keeps its room, so the player does not move when a call starts or ends. */}
      <p role="status" className="min-h-5 shrink-0 text-center text-sm text-muted">
        {inCall && 'You can play this after the call.'}
      </p>
    </div>
  );
}
