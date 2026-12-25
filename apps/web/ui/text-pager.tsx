import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode, UIEvent } from 'react';
import type { ArtifactSummary } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { IconButton } from './button';
import { cn } from './cn';

/**
 * The order stays while the text is on screen: one that changes meanwhile keeps its place,
 * so no step leads somewhere else than before. A new one comes first, as in the list.
 */
function useSteadyOrder(texts: ArtifactSummary[] | undefined) {
  const [order, setOrder] = useState<string[]>([]);
  const ids: string[] = texts?.map(({ id }) => id) ?? [];
  const next = [
    ...ids.filter((id) => !order.includes(id)),
    ...order.filter((id) => ids.includes(id)),
  ];
  if (next.join() !== order.join()) setOrder(next);
  return next;
}

/** Reading on puts the pill away. Scrolling back and reaching the end bring it back. */
function useReadingOn(shown: string) {
  const [away, setAway] = useState(false);
  const [of, setOf] = useState(shown);
  // Another text or file starts at its top, with the pill.
  if (of !== shown) {
    setOf(shown);
    setAway(false);
  }
  const last = useRef<{ area: Element; top: number }>(undefined);
  const scrolled = ({ target }: UIEvent) => {
    const area = target as HTMLElement;
    const end = area.scrollHeight - area.clientHeight;
    // A wide table inside a text scrolls sideways and says nothing about reading.
    if (!area.classList.contains('sheet-scroll') || end <= 0) return;
    // A phone bounces past both ends.
    const top = Math.min(Math.max(area.scrollTop, 0), end);
    const from = last.current?.area === area ? last.current.top : 0;
    const atEnd = top >= end - 8;
    if (!atEnd && Math.abs(top - from) < 8) return;
    last.current = { area, top };
    setAway(!atEnd && top > from);
  };
  return { away, scrolled };
}

/** How long the pill over a page stays strong. */
const restMs = 2000;

/** A page reports no scrolling to the app, so over it the pill steps back after a moment. */
function useResting(env: BrowserEnv, page: boolean, shown: string) {
  const [resting, setResting] = useState(false);
  const [touched, setTouched] = useState(0);
  useEffect(() => {
    setResting(false);
    return page ? env.later(() => setResting(true), restMs) : undefined;
  }, [env, page, shown, touched]);
  return { resting, wake: () => setTouched((count) => count + 1) };
}

/** To the text or file before and after the shown one, in the order of the list. */
function TextPager({
  texts,
  shown,
  show,
  away,
  resting,
  wake,
}: {
  texts: ArtifactSummary[] | undefined;
  shown: string;
  show: (id: string) => void;
  away: boolean;
  resting: boolean;
  wake: () => void;
}) {
  const order = useSteadyOrder(texts);
  const at = order.indexOf(shown);
  if (at < 0 || order.length < 2) return null;
  // With a file among them, a bare "2 of 2" would read as a page number.
  const mixed = !!texts?.some((text) => text.file);
  const noun = mixed ? 'item' : 'text';
  // An end keeps its button, and with it the focus of someone who paged there.
  const step = (label: string, to: string | undefined, Icon: typeof ChevronLeft) => (
    <IconButton
      label={label}
      aria-disabled={!to}
      className="text-ink aria-disabled:cursor-default aria-disabled:opacity-35"
      onClick={() => to && show(to)}
    >
      <Icon className="size-5" aria-hidden="true" />
    </IconButton>
  );
  return (
    <nav
      aria-label={mixed ? 'Items' : 'Texts'}
      onPointerDown={wake}
      onFocus={wake}
      className={cn(
        'absolute inset-x-0 bottom-3 z-10 mx-auto flex w-fit items-center rounded-full border border-line bg-side/85 shadow-md backdrop-blur motion-safe:transition-opacity',
        resting && 'opacity-35 hover:opacity-100 has-focus-visible:opacity-100',
        away &&
          'pointer-events-none opacity-0 has-focus-visible:pointer-events-auto has-focus-visible:opacity-100',
      )}
    >
      {step(`Previous ${noun}`, order[at - 1], ChevronLeft)}
      <p role="status" className="sr-only">
        {mixed && 'Item '}
        {at + 1} of {order.length}
      </p>
      <p aria-hidden="true" className="min-w-10 text-center text-sm tabular-nums">
        {at + 1}/{order.length}
      </p>
      {step(`Next ${noun}`, order[at + 1], ChevronRight)}
    </nav>
  );
}

/**
 * The content of one text or file with the pill to its neighbours floating over its lower edge.
 * With nothing to page to there is no pill and no room kept for it.
 */
export function PagedBody({
  env,
  texts,
  shown,
  show,
  page,
  children,
}: {
  env: BrowserEnv;
  texts: ArtifactSummary[] | undefined;
  shown: string;
  show: (id: string) => void;
  /** The content is the page of an HTML file. */
  page: boolean;
  children: ReactNode;
}) {
  const { away, scrolled } = useReadingOn(shown);
  const rest = useResting(env, page, shown);
  const paged = (texts?.length ?? 0) > 1;
  return (
    <div
      className={cn('sheet-body relative flex min-h-0 flex-1 flex-col', paged && 'is-paged')}
      onScrollCapture={scrolled}
    >
      {children}
      <TextPager texts={texts} shown={shown} show={show} away={away} {...rest} />
    </div>
  );
}
