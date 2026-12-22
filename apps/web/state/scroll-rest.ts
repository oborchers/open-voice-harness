/** Scrolling has to stay still this long to count as ended. */
export const restMs = 150;

export type Later = (work: () => void, milliseconds: number) => () => void;

/**
 * Tells when a scrolling area is at rest: no finger on it and no movement for a moment. iOS
 * ignores a scroll position set under a finger, and its momentum overwrites one.
 */
export function scrollRest(later: Later) {
  let cancel: (() => void) | undefined;
  let touching = false;
  const waiting: (() => void)[] = [];
  const release = () => {
    if (cancel || touching) return;
    for (const resolve of waiting.splice(0)) resolve();
  };
  const moved = () => {
    cancel?.();
    cancel = later(() => {
      cancel = undefined;
      release();
    }, restMs);
  };
  return {
    moved,
    touch(down: boolean) {
      touching = down;
      // Momentum starts when the finger lifts.
      if (!down) moved();
    },
    rest: () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        release();
      }),
  };
}
