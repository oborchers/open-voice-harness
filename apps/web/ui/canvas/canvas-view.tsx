import type { Decision } from '@ovh/core/contracts';
import { PanelLeft } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fitVisualViewport } from '../../platform/visual-viewport';
import { Button } from '../button';
import { CanvasBar, type BarProps } from './bar';
import type { Ports } from '../hooks';
import { useLayer } from '../layers';
import { Detail } from './detail';
import { DocumentRows, Reading, useDocuments } from './documents';
import { following, lists, walk } from './model';
import { DecisionList } from './list';
import { useDecisions, useSelectedDecision, type Answers } from './use-decisions';

export interface CanvasViewProps {
  ports: Ports;
  answers: Answers;
  /** The phone layout: the list and one question, never both. */
  narrow: boolean;
  signedIn: boolean;
  inCall: boolean;
  /** Back to the conversations. */
  leave: () => void;
  /** What must be seen from here too: the connection, warnings and waiting approvals. */
  status: ReactNode;
  /** The call bar and the input row below the list. */
  bar: BarProps;
  /** The narrow call bar below a question that covers the phone. */
  callBar: ReactNode;
}

/** Deadlines and "Later" move on their own, so the view reads the time again now and then. */
function useNow({ env }: Ports): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => env.every(30_000, () => setNow(Date.now())), [env]);
  return now;
}

function useCanvasState({ ports, narrow, signedIn }: CanvasViewProps) {
  const query = useDecisions(ports, signedIn);
  const now = useNow(ports);
  const value = query.data && lists(query.data, now);
  const order = value ? walk(value) : [];
  const [chosen, setChosen] = useState<{ id: string; asked: boolean }>();
  // Beside the list one question is always open. It then stays until the user moves on.
  if (!narrow && !chosen && order[0]) setChosen({ id: order[0], asked: false });
  const decision = useSelectedDecision(ports, query.data, chosen?.id);
  const documents = useDocuments(ports, signedIn).data ?? [];
  // A sheet that is read covers the chosen question until it is finished or left.
  const [reading, setReading] = useState<string>();
  const sheet = documents.find(({ id }) => id === reading);
  const choose = (id: string | undefined) => {
    setReading(undefined);
    setChosen(id ? { id, asked: true } : undefined);
  };
  const read = (id: string) => {
    if (narrow) setChosen(undefined);
    setReading(id);
  };
  /** After an answer the next question comes, unless the user has already moved on. */
  const answered = (id: string, walked: string[]) => {
    const next = following(walked, id);
    setChosen((current) => {
      if (current?.id !== id) return current;
      return next ? { id: next, asked: true } : undefined;
    });
  };
  const asked = !!chosen?.asked;
  return { query, now, value, order, decision, choose, answered, asked, documents, sheet, read };
}

/** The canvas follows the visible area, so an open phone keyboard never covers its keys. */
function useFittedCanvas() {
  const canvas = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (canvas.current ? fitVisualViewport(canvas.current) : undefined), []);
  return canvas;
}

function Head({ leave }: { leave: () => void }) {
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 px-2">
      <Button variant="ghost" size="sm" className="h-11 px-2" onClick={leave}>
        <PanelLeft className="size-5" aria-hidden="true" /> Conversations
      </Button>
      <h1 className="sr-only">Canvas</h1>
    </header>
  );
}

/** What waits for the user: the list of open questions and the one that is open. */
export function CanvasView(props: CanvasViewProps) {
  const { ports, answers, narrow, inCall, leave, status, bar, callBar } = props;
  const state = useCanvasState(props);
  const { query, now, value, order, choose, answered, asked, documents, sheet, read } = state;
  const decision = sheet ? undefined : state.decision;
  const canvas = useFittedCanvas();
  const open = !!(decision || sheet);
  const covering = narrow && open;
  const back = () => choose(undefined);
  useLayer(back, covering);
  const detail = (shown: Decision) => (
    <Detail
      key={shown.id}
      ports={ports}
      decision={shown}
      all={query.data ?? []}
      order={order}
      answers={answers}
      now={now}
      inCall={inCall}
      back={narrow ? back : undefined}
      choose={choose}
      focus={asked}
      answered={answered}
      callBar={narrow ? callBar : null}
    />
  );
  return (
    <div
      ref={canvas}
      className="fixed inset-x-0 top-[var(--visible-top,0px)] flex h-[var(--visible-height,100dvh)] flex-col bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink"
    >
      {!covering && <Head leave={leave} />}
      {status}
      <div className="flex min-h-0 flex-1">
        {!covering && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col md:w-[24rem] md:flex-none md:border-r md:border-line">
            <DocumentRows documents={documents} selected={sheet?.id} choose={read} />
            <DecisionList
              lists={value}
              failed={query.isError}
              retry={() => void query.refetch()}
              selected={narrow ? undefined : decision?.id}
              choose={(next) => choose(next.id)}
              now={now}
            />
          </div>
        )}
        {decision && detail(decision)}
        <Reading
          ports={ports}
          sheet={sheet}
          back={narrow ? back : undefined}
          open={choose}
          callBar={narrow ? callBar : null}
        />
        {!narrow && !open && <div className="flex-1" />}
      </div>
      {!covering && <CanvasBar {...bar} />}
    </div>
  );
}
