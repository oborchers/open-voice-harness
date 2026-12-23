import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ArtifactSummary } from '@ovh/core/contracts';
import { IconButton } from './button';

/** To the text before and after the shown one, in the order of the list. */
export function TextPager({
  texts,
  shown,
  show,
}: {
  texts: ArtifactSummary[] | undefined;
  shown: string;
  show: (id: string) => void;
}) {
  const at = texts?.findIndex(({ id }) => id === shown) ?? -1;
  if (!texts || at < 0 || texts.length < 2) return null;
  // An end keeps its button, and with it the focus of someone who paged there.
  const step = (label: string, to: ArtifactSummary | undefined, Icon: typeof ChevronLeft) => (
    <IconButton
      label={label}
      aria-disabled={!to}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={() => to && show(to.id)}
    >
      <Icon className="size-5" aria-hidden="true" />
    </IconButton>
  );
  return (
    <nav
      aria-label="Texts"
      className="flex shrink-0 items-center justify-center gap-2 border-t border-line"
    >
      {step('Previous text', texts[at - 1], ChevronLeft)}
      <p role="status" className="min-w-16 text-center text-sm text-muted tabular-nums">
        {at + 1} of {texts.length}
      </p>
      {step('Next text', texts[at + 1], ChevronRight)}
    </nav>
  );
}
