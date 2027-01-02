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

export function useUnseen(decision: Decision) {
  const lay = useLay();
  const [revealed, setRevealed] = useState(false);
  const hidden =
    !!lay &&
    decision.content.form === 'approval' &&
    coveredBy(decision, lay.bench.parts).some((part) => behind(lay, part));
  return {
    hidden,
    revealed,
    /** The card shows all of it at once; what lies on the workbench stays as it is. */
    reveal() {
      setRevealed(true);
      lay!.card();
    },
  };
}
