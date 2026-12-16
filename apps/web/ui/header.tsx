import type { Ref } from 'react';
import type { AudioContext } from '@ovh/core/contracts';
import {
  CircleAlert,
  Inbox,
  ListTree,
  LoaderCircle,
  Moon,
  PanelLeft,
  Sun,
  Zap,
} from 'lucide-react';
import type { Board } from '../state/tasks';
import { Button, IconButton } from './button';
import { cn } from './cn';
import { Brand } from './logo';
import { ContextRing } from './context-ring';

export interface HeaderProps {
  conversationsButton?: Ref<HTMLButtonElement>;
  tasksButton: Ref<HTMLButtonElement>;
  inbox?: {
    count?: number | undefined;
    button: Ref<HTMLButtonElement>;
    open: boolean;
    narrow: boolean;
    toggle: () => void;
  };
  title: string;
  board: Board;
  otherActivity: { label: string; waiting: boolean } | undefined;
  tasksOpen: boolean;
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

function InboxButton({ inbox }: { inbox: NonNullable<HeaderProps['inbox']> }) {
  const props = { ref: inbox.button, 'aria-expanded': inbox.open, onClick: inbox.toggle };
  const label = inbox.count === undefined ? 'Inbox' : `Inbox, ${inbox.count} unread`;
  const icon = <Inbox className="size-4" aria-hidden="true" />;
  const count =
    inbox.count !== undefined && inbox.count > 0 ? (
      <span className="text-xs font-semibold tabular-nums" aria-hidden="true">
        {inbox.count}
      </span>
    ) : null;
  return inbox.narrow ? (
    <IconButton label={label} {...props}>
      {icon}
      {count}
    </IconButton>
  ) : (
    <Button size="md" className="px-3" aria-label={label} {...props}>
      {icon} Inbox{count}
    </Button>
  );
}

function TasksButton({ board, tasksButton, tasksOpen, toggleTasks }: HeaderProps) {
  const count =
    board.waiting ||
    board.tasks.filter((task) => task.tone === 'running').length + board.voiceTools.length;
  return (
    <Button
      ref={tasksButton}
      size="md"
      className="px-3"
      aria-label={tasksLabel(board, count)}
      aria-expanded={tasksOpen}
      onClick={toggleTasks}
    >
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

function StatusLine({
  label,
  waiting,
  toggle,
}: {
  label: string;
  waiting: boolean;
  toggle: () => void;
}) {
  const Icon = waiting ? CircleAlert : LoaderCircle;
  return (
    <button
      type="button"
      onClick={toggle}
      className={cn(
        // A row of its own on narrow screens, part of the top row otherwise.
        'order-last col-span-full flex h-8 w-full min-w-0 cursor-pointer items-center justify-center gap-2 px-2 text-sm md:order-none md:w-auto md:max-w-[45%]',
        waiting ? 'font-medium text-warn' : 'text-muted',
      )}
    >
      <Icon className={cn('size-4 shrink-0', !waiting && 'motion-safe:animate-spin')} />
      <span className="truncate">{label}</span>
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

function HeaderControls(props: HeaderProps) {
  return (
    <div className="col-start-3 flex max-w-[48vw] flex-wrap items-center justify-end gap-x-2 md:max-w-none md:flex-nowrap">
      {props.autoApprove && <AutoApprove />}
      {props.context !== undefined && <ContextRing snapshot={props.context} />}
      {props.inbox && !props.inbox.narrow && <InboxButton inbox={props.inbox} />}
      <TasksButton {...props} />
      <IconButton
        label={props.dark ? 'Use light theme' : 'Use dark theme'}
        onClick={props.toggleTheme}
      >
        {props.dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </IconButton>
    </div>
  );
}

export function Header(props: HeaderProps) {
  const { board } = props;
  const summary = props.otherActivity?.label ?? board.summary;
  const waiting = props.otherActivity?.waiting ?? board.waiting > 0;
  return (
    <header className="shrink-0">
      <div className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-2 py-1.5 md:flex md:gap-x-2 md:px-4">
        {props.showConversations && (
          <>
            <div className="flex items-center justify-self-start">
              <IconButton
                ref={props.conversationsButton}
                label="Show conversations"
                onClick={props.showConversations}
              >
                <PanelLeft className="size-4" />
              </IconButton>
              {props.inbox?.narrow && <InboxButton inbox={props.inbox} />}
            </div>
            <Brand className="col-start-2 justify-self-center" />
          </>
        )}
        {props.title ? (
          <h1 className="hidden min-w-0 flex-1 truncate px-2 text-sm font-semibold md:block">
            {props.title}
          </h1>
        ) : (
          <span className="hidden flex-1 md:block" />
        )}
        {summary && !props.quiet && (
          <StatusLine label={summary} waiting={waiting} toggle={props.toggleTasks} />
        )}
        <HeaderControls {...props} />
      </div>
      {props.title && (
        <p className="truncate px-6 py-1 text-center text-sm font-semibold md:hidden">
          {props.title}
        </p>
      )}
      {/* Present from the start, so that a new request is announced. */}
      <p role="status" className="sr-only">
        {waiting ? summary : ''}
      </p>
    </header>
  );
}
