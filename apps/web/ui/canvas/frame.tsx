import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** How much of the free height stays above, so that the card stands a little above the middle. */
const above = 0.4;

/**
 * The place of the card on a large screen, with the counter as wide as the card. The height above
 * is measured once for each card, so that typing or opening a panel moves nothing.
 */
export function Frame({
  counter,
  place,
  surface,
  children,
}: {
  counter: ReactNode;
  /** Changes when the card is another one or its content arrived. Empty stays at the top. */
  place: string;
  /** The stage is the surface of the workbench: the card's parts are placed on it. */
  surface: boolean;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const free = frame.current!.clientHeight - box.current!.offsetHeight;
      setTop(place ? Math.max(0, Math.round(free * above)) : 0);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(frame.current!);
    return () => watch.disconnect();
  }, [place]);
  return (
    <div
      ref={frame}
      data-surface={surface ? '' : undefined}
      className={
        surface
          ? 'relative min-h-0 flex-1 overflow-hidden'
          : 'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-6'
      }
    >
      <div
        ref={box}
        style={{ marginTop: top }}
        className={
          surface
            ? 'contents'
            : 'mx-auto flex w-full max-w-xl shrink-0 flex-col pb-6 min-[120rem]:not-has-[[data-wide],[data-long],[data-list]]:max-w-4xl has-[[data-list]]:max-w-2xl has-[[data-long]]:max-w-3xl min-[120rem]:has-[[data-long]]:max-w-6xl has-[[data-wide]]:max-w-[110rem] min-[120rem]:has-[[data-wide]]:max-w-[125rem]'
        }
      >
        <div className={surface ? 'hidden' : 'flex pb-4'}>{counter}</div>
        {children}
      </div>
    </div>
  );
}
