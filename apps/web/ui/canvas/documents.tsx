import type { DecisionState, Document as Sheet } from '@ovh/core/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from '../button';
import type { Ports } from '../hooks';
import { Markdown } from '../markdown';
import { CardLayout } from './card-layout';
import { CardMenu, type MenuEntry } from './card-menu';
import { stamp } from './model';
import { Files } from './refs';

const documentsKey = ['documents'] as const;

/** A sheet that is only a basis shows beside its question and not here. */
const toRead = (sheets: Sheet[]) => sheets.filter((sheet) => !sheet.basis);

/** The current documents of the working folder that wait to be read, newest first. */
export function useDocuments({ api }: Ports, enabled: boolean) {
  return useQuery({
    queryKey: documentsKey,
    queryFn: () => api.documents(),
    select: toRead,
    enabled,
    refetchOnMount: 'always',
  });
}

const facts = ({ sender, topic, updated_at }: Sheet) =>
  [sender, topic, stamp(updated_at)].filter(Boolean).join(' · ');

/** The sheets that wait to be read, in the full list. Nothing when there are none. */
export function DocumentRows({
  query,
  choose,
}: {
  query: ReturnType<typeof useDocuments>;
  choose: (id: string) => void;
}) {
  const documents = query.data ?? [];
  if (!documents.length && !query.isError) return null;
  return (
    <nav aria-label="To read">
      <h2 className="px-4 py-2 text-sm font-semibold text-muted">To read</h2>
      {query.isError && (
        <p role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-warn">
          The sheets could not be loaded.
          <Button onClick={() => void query.refetch()}>Try again</Button>
        </p>
      )}
      <ul>
        {documents.map((sheet) => (
          <li key={sheet.id} className="border-t border-line">
            <button
              type="button"
              className="flex min-h-[60px] w-full cursor-pointer flex-col justify-center px-4 py-2 text-left hover:bg-soft"
              onClick={() => choose(sheet.id)}
            >
              <span className="line-clamp-2 text-base break-words">{sheet.title}</span>
              <span className="truncate text-sm text-muted">{facts(sheet)}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const states: Record<DecisionState, string> = {
  open: 'Open',
  clarifying: 'You asked back',
  submitted: 'Sent',
  answered: 'Answered',
  done: 'Done',
  failed: 'Failed',
  closed: 'Closed',
};

/** The decisions that a sheet names, each as it stands now. A name without one shows nothing. */
function Named({ sheet, open }: { sheet: Sheet; open: (id: string) => void }) {
  const lines = (sheet.decisions ?? []).filter((line) => line.id);
  if (!lines.length) return null;
  return (
    <ul aria-label="Questions in this sheet" className="border-t border-line">
      {lines.map((line) => (
        <li key={line.ref} className="border-b border-line">
          <button
            type="button"
            className="flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 py-2 text-left hover:bg-soft"
            onClick={() => open(line.id!)}
          >
            <span className="min-w-0 text-base break-words">{line.question}</span>
            <span className="shrink-0 text-sm text-muted">{states[line.state!]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The one key of a sheet. "Seen" takes it away everywhere. */
function Seen({ ports, sheet, seen }: { ports: Ports; sheet: Sheet; seen: () => void }) {
  const client = useQueryClient();
  const finish = useMutation({
    mutationFn: () => ports.api.finishDocument(sheet),
    onSuccess: () => {
      seen();
      return client.invalidateQueries({ queryKey: documentsKey });
    },
  });
  return (
    <>
      {finish.isError && (
        <p role="alert" className="text-sm font-medium text-warn">
          Not received yet. Press “Seen” again.
        </p>
      )}
      <Button
        variant="primary"
        className="min-h-14 w-full"
        disabled={finish.isPending}
        onClick={() => finish.mutate()}
      >
        Seen
      </Button>
    </>
  );
}

interface SheetCardProps {
  ports: Ports;
  sheet: Sheet;
  narrow: boolean;
  /** The user opened this card, so the reader starts at it. */
  focus: boolean;
  /** The other cards of the stack, as on a question. */
  steps: ReactNode;
  /** What the card menu offers. */
  menu: MenuEntry[][];
  /** Opens a decision that the sheet names. */
  open: (id: string) => void;
  /** Called once the server took "Seen". */
  seen: () => void;
}

/** A sheet as a card: its text is what there is to look at, "Seen" its one answer. */
export function SheetCard({
  ports,
  sheet,
  narrow,
  focus,
  steps,
  menu,
  open,
  seen,
}: SheetCardProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef(focus);
  useEffect(() => {
    if (asked.current) heading.current?.focus({ preventScroll: true });
  }, []);
  const head = (
    <CardMenu groups={menu}>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted">{facts(sheet)}</p>
        <h2
          ref={heading}
          // A Tab stop, so the keyboard reaches the menu of the card.
          tabIndex={0}
          className="rounded-md text-lg font-semibold break-words md:text-2xl"
        >
          {sheet.title}
        </h2>
      </div>
    </CardMenu>
  );
  const basis = (
    <div className="flex min-w-0 flex-col gap-3">
      <Markdown text={sheet.text} />
      <Files ports={ports} ids={sheet.refs} />
      <Named sheet={sheet} open={open} />
    </div>
  );
  const keys = (
    <div className="flex flex-col gap-2">
      <Seen ports={ports} sheet={sheet} seen={seen} />
      {steps}
    </div>
  );
  return <CardLayout label="Sheet" {...{ narrow, head, basis, keys }} />;
}
