/** What an approval covers must be in sight on the workbench before an answer counts. */
import { basisParts, type Decision } from '@ovh/core/contracts';
import { useState } from 'react';
import { covered } from './bench-geometry';
import { useLay, type Lay } from './parts';

/** What the card itself writes; an approval covers its own text and what it points to. */
const written = new Set(['reply', 'facts', 'context']);

/**
 * The question itself and all that it covers: what it names, and what the server lists with it,
 * such as the files of a sheet.
 */
const coveredBy = (decision: Decision, listed: readonly string[]) => {
  const named = basisParts(decision).map(({ part }) => part);
  return [...new Set(['question', ...named, ...listed])].filter((part) => !written.has(part));
};

/** The window that shows a part: its own, or that of the item which lies there for it. */
const windowFor = ({ bench, window }: Lay, part: string) =>
  window(part) ?? bench.windows.find((one) => !one.part && one.ref === part);

function behind(lay: Lay, part: string) {
  const own = windowFor(lay, part);
  if (!own) return true;
  const others = lay.bench.windows.filter(({ key }) => key !== own.key);
  return covered(own, others);
}

/** Takes what does not show back to where it is seen: laid there again, or brought to the front. */
function bring(lay: Lay, part: string) {
  const own = windowFor(lay, part);
  const item = lay.window('question')?.item;
  if (own) lay.bench.raise(own);
  else if (item !== undefined) lay.bench.bringBack({ item, part, title: '' });
}

export function useUnseen(decision: Decision) {
  const lay = useLay();
  const [revealed, setRevealed] = useState(false);
  const missing =
    lay && decision.content.form === 'approval'
      ? coveredBy(decision, lay.bench.parts).filter((part) => behind(lay, part))
      : [];
  return {
    hidden: missing.length > 0,
    revealed,
    reveal() {
      setRevealed(true);
      for (const part of missing) bring(lay!, part);
    },
  };
}
