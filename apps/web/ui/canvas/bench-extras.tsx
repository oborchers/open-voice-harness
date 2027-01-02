import { topicKey, type Decision } from '@ovh/core/contracts';
import { Plus, Undo2 } from 'lucide-react';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { bringBack, lay } from './bench-layout';
import { useDocuments } from './documents';
import { measure, useBench } from './parts';
import { ReferencedSheet } from './refs';

/** The sheets of the question's topic that it does not already rest on. */
function useBeside(ports: Ports, { content }: Decision) {
  const documents = useDocuments(ports, true);
  const topic = content.topic ? topicKey(content.topic) : undefined;
  return (documents.data ?? []).filter(
    (sheet) =>
      !!topic && topicKey(sheet.topic ?? '') === topic && !content.refs?.includes(sheet.id),
  );
}

interface Beside {
  ports: Ports;
  decision: Decision;
}

/**
 * The sheets that were laid beside the question, as further parts of the card. They stay whatever
 * a newer version of the question says; one that the shown version rests on is on the card anyway.
 */
export function LaidBeside({ ports }: { ports: Ports }) {
  const { layout, rests } = useBench();
  return layout.added
    .filter((id) => !rests.includes(id))
    .map((id) => <ReferencedSheet key={id} ports={ports} id={id} />);
}

/** Brings a part that was just laid down into sight, once it is drawn. */
function reveal(card: HTMLElement, id: string) {
  card.ownerDocument.defaultView?.requestAnimationFrame(() =>
    card.querySelector(`[data-part="${id}"]`)?.scrollIntoView({ block: 'nearest' }),
  );
}

/**
 * The few keys that bring something in or back. They lie over the foot of the stage, so that
 * their coming and going moves nothing.
 */
export function BenchKeys({ ports, decision }: Beside) {
  const { layout, change } = useBench();
  const offered = useBeside(ports, decision).filter((sheet) => !layout.added.includes(sheet.id));
  const add = (button: HTMLElement, id: string) => {
    const card = button.closest('[data-stage]')!.querySelector<HTMLElement>('[data-bench]')!;
    const now = measure(card);
    change((before) => lay(before, id, now, 'question'));
    reveal(card, id);
  };
  const key = 'pointer-events-auto bg-bg shadow-md';
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-wrap justify-center gap-2 px-6 py-2">
      {layout.away.map(({ id, name }) => (
        <Button
          key={id}
          variant="outline"
          className={key}
          onClick={() => change((now) => bringBack(now, id))}
        >
          <Undo2 className="size-4" aria-hidden="true" />
          Bring back {name}
        </Button>
      ))}
      {offered.map((sheet) => (
        <Button
          key={sheet.id}
          variant="outline"
          className={key}
          onClick={(event) => add(event.currentTarget, sheet.id)}
        >
          <Plus className="size-4" aria-hidden="true" />
          Add {sheet.title}
        </Button>
      ))}
    </div>
  );
}
