import type { Ref } from 'react';
import type { AudioContext } from '@ovh/core/contracts';
import { CircleAlert, ListTree, LoaderCircle, Moon, PanelLeft, Sun, Zap } from 'lucide-react';
import type { Board } from '../state/tasks';
import { Button, IconButton } from './button';
import { cn } from './cn';
import { Brand } from './logo';
import { ContextRing } from './context-ring';

export interface HeaderProps {
  conversationsButton?: Ref<HTMLButtonElement>;
  title: string;
  board: Board;
  context: AudioContext | null | undefined;
  dark: boolean;
  autoApprove: boolean;
  /** The task panel or the transcript already says what waits. */
  quiet: boolean;
  /** Absent while the desktop side bar is already open. */
  showConversations: (() => void) | undefined;
  toggleTasks: () => void;
  toggleTheme: () => void;
}

function TasksButton({ board, toggle }: { board: Board; toggle: () => void }) {
  const count =
    board.waiting ||
    board.tasks.filter((task) => task.tone === 'running').length + board.voiceTools.length;
  return (
    <Button size="md" className="px-3" aria-label={tasksLabel(board, count)} onClick={toggle}>
      <ListTree className="size-4" />
      <span className="hidden sm:inline">Tasks</span>
      {count > 0 && (
        <span className={cn('text-xs font-semibold', board.waiting ? 'text-warn' : 'text-muted')}>
          {count}
        </span>
      )}
    </Button>
  );
}
function tasksLabel(board: Board, count: number): string {
  if (board.waiting) return `Tasks, ${count} waiting for you`;
  return count ? `Tasks, ${count} running` : 'Tasks';
}

function StatusLine({ board, toggle }: { board: Board; toggle: () => void }) {
  const Icon = board.waiting ? CircleAlert : LoaderCircle;
  return (
    <button
      type="button"
      onClick={toggle}
      className={cn(
        // A row of its own on narrow screens, part of the top row otherwise.
        'order-last col-span-full flex h-8 w-full min-w-0 cursor-pointer items-center justify-center gap-2 px-2 text-sm md:order-none md:w-auto md:max-w-[45%]',
        board.waiting ? 'font-medium text-warn' : 'text-muted',
      )}
    >
      <Icon className={cn('size-4 shrink-0', !board.waiting && 'motion-safe:animate-spin')} />
      <span className="truncate">{board.summary}</span>
    </button>
  );
}

function AutoApprove() {
  return (
    <span
      title="Agents and enabled built-in tools can act without asking"
      className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-muted px-2 text-xs font-semibold"
    >
      <Zap className="size-3.5" />
      <span className="sm:hidden">Auto</span>
      <span className="hidden sm:inline">Auto-approve</span>
    </span>
  );
}

export function Header(props: HeaderProps) {
  const { board } = props;
  return (
    <header className="shrink-0">
      <div className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-2 py-1.5 md:flex md:gap-x-2 md:px-4">
        {props.showConversations && (
          <>
            <IconButton
              className="justify-self-start"
              ref={props.conversationsButton}
              label="Show conversations"
              onClick={props.showConversations}
            >
              <PanelLeft className="size-4" />
            </IconButton>
            <Brand className="col-start-2" />
          </>
        )}
        {props.title ? (
          <h1 className="hidden min-w-0 flex-1 truncate px-2 text-sm font-semibold md:block">
            {props.title}
          </h1>
        ) : (
          <span className="hidden flex-1 md:block" />
        )}
        {board.summary && !props.quiet && <StatusLine board={board} toggle={props.toggleTasks} />}
        <div className="col-start-3 flex flex-wrap items-center justify-end gap-x-2 md:flex-nowrap">
          {props.autoApprove && <AutoApprove />}
          {props.context !== undefined && <ContextRing snapshot={props.context} />}
          <TasksButton board={board} toggle={props.toggleTasks} />
          <IconButton
            label={props.dark ? 'Use light theme' : 'Use dark theme'}
            onClick={props.toggleTheme}
          >
            {props.dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </IconButton>
        </div>
      </div>
      {props.title && (
        <p className="truncate px-6 py-1 text-center text-sm font-semibold md:hidden">
          {props.title}
        </p>
      )}
      {/* Present from the start, so that a new request is announced. */}
      <p role="status" className="sr-only">
        {board.waiting ? board.summary : ''}
      </p>
    </header>
  );
}
