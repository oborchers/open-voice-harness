import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { ArtifactSummary } from '@ovh/core/contracts';
import { IconButton } from './button';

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

/** To the text or file before and after the shown one, in the order of the list. */
export function TextPager({
  texts,
  shown,
  show,
}: {
  texts: ArtifactSummary[] | undefined;
  shown: string;
  show: (id: string) => void;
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
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={() => to && show(to)}
    >
      <Icon className="size-5" aria-hidden="true" />
    </IconButton>
  );
  return (
    <nav
      aria-label={mixed ? 'Items' : 'Texts'}
      className="flex shrink-0 items-center justify-center gap-2 border-t border-line"
    >
      {step(`Previous ${noun}`, order[at - 1], ChevronLeft)}
      <p role="status" className="min-w-16 text-center text-sm text-muted tabular-nums">
        {mixed && 'Item '}
        {at + 1} of {order.length}
      </p>
      {step(`Next ${noun}`, order[at + 1], ChevronRight)}
    </nav>
  );
}
