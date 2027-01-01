import type { DecisionState, Document as Sheet } from '@ovh/core/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from '../button';
import { cn } from '../cn';
import type { Ports } from '../hooks';
import { Markdown } from '../markdown';
import { stamp } from './model';

const documentsKey = ['documents'] as const;

/** The current documents of the working folder, newest first. */
export function useDocuments({ api }: Ports, enabled: boolean) {
  return useQuery({
    queryKey: documentsKey,
    queryFn: () => api.documents(),
    enabled,
    refetchOnMount: 'always',
  });
}

const facts = ({ sender, topic, updated_at }: Sheet) =>
  [sender, topic, stamp(updated_at)].filter(Boolean).join(' · ');

/** The sheets that wait to be read, above the questions. Nothing when there are none. */
export function DocumentRows({
  query,
  selected,
  choose,
}: {
  query: ReturnType<typeof useDocuments>;
  selected: string | undefined;
  choose: (id: string) => void;
}) {
  const documents = query.data ?? [];
  if (!documents.length && !query.isError) return null;
  return (
    <nav
      aria-label="To read"
      className="max-h-[40%] shrink-0 overflow-y-auto overscroll-contain border-b border-line"
    >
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
              aria-current={sheet.id === selected || undefined}
              className={cn(
                'flex min-h-[60px] w-full cursor-pointer flex-col justify-center px-4 py-2 text-left hover:bg-soft',
                sheet.id === selected && 'bg-soft',
              )}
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
function Seen({ ports, sheet }: { ports: Ports; sheet: Sheet }) {
  const client = useQueryClient();
  const finish = useMutation({
    mutationFn: () => ports.api.finishDocument(sheet),
    onSuccess: () => client.invalidateQueries({ queryKey: documentsKey }),
  });
  return (
    <div className="shrink-0 border-t border-line px-4 py-3">
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        {finish.isError && (
          <p role="alert" className="text-sm font-medium text-warn">
            Not received yet. Press “Seen” again.
          </p>
        )}
        <Button variant="primary" disabled={finish.isPending} onClick={() => finish.mutate()}>
          Seen
        </Button>
      </div>
    </div>
  );
}

interface BodyProps {
  ports: Ports;
  sheet: Sheet;
  /** Present on a phone, where the sheet covers the list. */
  back: (() => void) | undefined;
  /** Opens a decision that the sheet names. */
  open: (id: string) => void;
  callBar: ReactNode;
}

/** The opened sheet, where a question and its answers stand otherwise. */
export function Reading({
  sheet,
  ...props
}: Omit<BodyProps, 'sheet'> & { sheet: Sheet | undefined }) {
  return sheet ? <Body key={sheet.id} sheet={sheet} {...props} /> : null;
}

function Body({ ports, sheet, back, open, callBar }: BodyProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <section
      aria-label="Sheet"
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${back ? 'pb-[env(safe-area-inset-bottom)]' : ''}`}
    >
      {back && (
        <div className="flex min-h-14 shrink-0 items-center px-2">
          <Button variant="ghost" size="sm" className="h-11 px-2" onClick={back}>
            <ChevronLeft className="size-5" aria-hidden="true" /> Back
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        <div className="mx-auto flex max-w-2xl flex-col gap-3">
          <p className="text-sm text-muted">{facts(sheet)}</p>
          <h2
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold break-words outline-none"
          >
            {sheet.title}
          </h2>
          <Markdown text={sheet.text} />
          <Named sheet={sheet} open={open} />
        </div>
      </div>
      <Seen ports={ports} sheet={sheet} />
      {callBar}
    </section>
  );
}
