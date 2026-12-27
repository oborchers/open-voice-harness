import type { ReactNode, Ref } from 'react';
import type { AudioContext } from '@ovh/core/contracts';
import { DropdownMenu } from 'radix-ui';
import {
  CircleAlert,
  FileText,
  Inbox,
  ListTree,
  LayoutGrid,
  Maximize2,
  LoaderCircle,
  PanelLeft,
  Plus,
  Timer,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Board } from '../state/tasks';
import { IconButton } from './button';
import { cn } from './cn';
import { Brand } from './logo';
import { ContextRing } from './context-ring';
import { optionItem } from './conversation-options';
import { useMenuLayer } from './layers';

/** One side area, as the header offers it. */
interface HeaderArea {
  open: boolean;
  toggle: () => void;
  /** A second line under the name, in the More menu. */
  meta?: string | undefined;
  /** A number on the entry. Only unread inbox items get one. */
  count?: number | undefined;
  /** The area has nothing to open. It stays in its place and becomes inactive. */
  disabled?: boolean;
  button?: Ref<HTMLButtonElement>;
}

export interface HeaderProps {
  conversationsButton?: Ref<HTMLButtonElement>;
  inbox: HeaderArea | undefined;
  tasks: HeaderArea & { waiting: boolean };
  files: HeaderArea;
  usage: HeaderArea;
  /** The phone layout: the areas sit behind one More button. */
  narrow: boolean;
  moreButton?: Ref<HTMLButtonElement>;
  /** The call time, or "Connecting…", next to the side bar button. */
  clock: ReactNode;
  /** The full screen call. Present while a call exists, next to More. */
  fullscreen: { open: () => void; button: Ref<HTMLButtonElement> } | undefined;
  board: Board;
  otherActivity: { label: string; waiting: boolean } | undefined;
  context: AudioContext | null | undefined;
  autoApprove: boolean;
  /** The task panel or the transcript already says what waits. */
  quiet: boolean;
  /** Absent while the desktop side bar is already open. */
  showConversations: (() => void) | undefined;
  /** Absent unless an existing conversation is viewed. */
  newConversation: (() => void) | undefined;
  toggleTasks: () => void;
}

const names = {
  inbox: { name: 'Inbox', icon: Inbox },
  tasks: { name: 'Tasks', icon: ListTree },
  files: { name: 'Texts and files', icon: FileText },
  usage: { name: 'Usage', icon: Timer },
} as const satisfies Record<string, { name: string; icon: LucideIcon }>;
type AreaName = keyof typeof names;

function areaLabel(key: AreaName, area: HeaderArea): string {
  const { name } = names[key];
  return area.meta ? `${name}, ${area.meta}` : name;
}

function AreaButton({ area: key, ...props }: { area: AreaName } & HeaderProps) {
  const area = props[key];
  if (!area) return null;
  const { icon: Icon } = names[key];
  const count = area.count !== undefined && area.count > 0 ? area.count : undefined;
  return (
    <IconButton
      {...(area.button ? { ref: area.button } : {})}
      label={areaLabel(key, area)}
      aria-expanded={area.open}
      disabled={area.disabled === true}
      onClick={area.toggle}
      className="relative"
    >
      <Icon className="size-4" aria-hidden="true" />
      {count !== undefined && (
        <span
          className="absolute top-1 right-0.5 min-w-4 rounded-full bg-accent px-1 text-center text-[0.625rem] font-semibold text-bg tabular-nums"
          aria-hidden="true"
        >
          {count}
        </span>
      )}
    </IconButton>
  );
}

function MoreItem({ area: key, ...props }: { area: AreaName } & HeaderProps) {
  const area = props[key];
  if (!area) return null;
  const { name, icon: Icon } = names[key];
  return (
    <DropdownMenu.Item
      className={cn(optionItem, 'data-disabled:opacity-50')}
      disabled={area.disabled === true}
      onSelect={area.toggle}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{name}</span>
        {area.meta && <span className="text-xs text-muted">{area.meta}</span>}
      </span>
      {area.count !== undefined && area.count > 0 && (
        <span className="text-xs font-semibold tabular-nums" aria-hidden="true">
          {area.count}
        </span>
      )}
    </DropdownMenu.Item>
  );
}

/** On a phone: Inbox, Tasks, Files and Usage behind one button. Only unread inbox items get a number. */
function More(props: HeaderProps) {
  const unread = props.inbox?.count ?? 0;
  const label = unread > 0 ? `More, ${unread} unread` : 'More';
  const menu = useMenuLayer();
  return (
    <DropdownMenu.Root {...menu}>
      <DropdownMenu.Trigger asChild>
        <IconButton
          {...(props.moreButton ? { ref: props.moreButton } : {})}
          label={label}
          className="relative"
        >
          <LayoutGrid className="size-4" aria-hidden="true" />
          {unread > 0 && (
            <span
              className="absolute top-1 right-0.5 min-w-4 rounded-full bg-accent px-1 text-center text-[0.625rem] font-semibold text-bg tabular-nums"
              aria-hidden="true"
            >
              {unread}
            </span>
          )}
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          className="z-50 min-w-52 rounded-xl border border-line bg-raise p-1 shadow-lg"
        >
          {props.inbox && <MoreItem area="inbox" {...props} />}
          <MoreItem area="tasks" {...props} />
          <MoreItem area="files" {...props} />
          <MoreItem area="usage" {...props} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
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

/** The side bar button and, next to it, the call time or without a call "New conversation". */
function HeaderStart({
  showConversations,
  conversationsButton,
  clock,
  newConversation,
}: HeaderProps) {
  if (!showConversations && !clock) return null;
  return (
    <div className="flex min-w-0 items-center justify-self-start">
      {showConversations && (
        <IconButton
          ref={conversationsButton}
          label="Show conversations"
          onClick={showConversations}
        >
          <PanelLeft className="size-4" />
        </IconButton>
      )}
      {/* One width for the plus and the call time, so that the logo beside them stays. */}
      <span className={cn('flex items-center', showConversations && 'md:min-w-28')}>
        {clock ||
          (showConversations && newConversation && (
            <IconButton label="New conversation" onClick={newConversation}>
              <Plus className="size-4" aria-hidden="true" />
            </IconButton>
          ))}
      </span>
    </div>
  );
}

function HeaderControls(props: HeaderProps) {
  return (
    <div className="col-start-3 flex max-w-[48vw] flex-wrap items-center justify-end gap-x-1 md:max-w-none md:flex-nowrap">
      {props.autoApprove && <AutoApprove />}
      {props.context !== undefined && <ContextRing snapshot={props.context} />}
      {props.fullscreen && (
        <IconButton
          ref={props.fullscreen.button}
          label="Full screen call"
          onClick={props.fullscreen.open}
        >
          <Maximize2 className="size-4" aria-hidden="true" />
        </IconButton>
      )}
      {props.narrow ? (
        <More {...props} />
      ) : (
        <>
          {props.inbox && <AreaButton area="inbox" {...props} />}
          <AreaButton area="tasks" {...props} />
          <AreaButton area="files" {...props} />
          <AreaButton area="usage" {...props} />
        </>
      )}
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
        <HeaderStart {...props} />
        {props.showConversations && <Brand className="col-start-2 justify-self-center" />}
        <span className="hidden flex-1 md:block" />
        {summary && !props.quiet && (
          <StatusLine label={summary} waiting={waiting} toggle={props.toggleTasks} />
        )}
        <HeaderControls {...props} />
      </div>
      {/* Present from the start, so that a new request is announced. */}
      <p role="status" className="sr-only">
        {waiting ? summary : ''}
      </p>
    </header>
  );
}
