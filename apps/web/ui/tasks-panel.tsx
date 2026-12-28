import { useEffect, useState, type MouseEvent, type ReactNode, type Ref } from 'react';
import type { BrowserEnv } from '../platform/browser';
import {
  Check,
  ArrowUpRight,
  ChevronDown,
  Circle,
  CircleAlert,
  CircleX,
  FileText,
  LoaderCircle,
  Search,
  SquarePen,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Board, Step, TaskView, Tone, VoiceToolView } from '../state/tasks';
import { executionRouteLabel } from '../state/agent-execution';
import type { RecordedActivity } from '../state/recorded-activity';
import { ApprovalCard } from './approval-card';
import type { Answer } from './approval-card';
import { Button } from './button';
import { Markdown } from './markdown';
import { RemoteTaskControls } from './remote-task';
import type { RemoteTasks } from './remote-task-queries';
import { SideHead } from './side-area';
import { Topic } from './topic';
import { cn } from './cn';

const toneIcons: Record<Tone, LucideIcon> = {
  needs: CircleAlert,
  running: LoaderCircle,
  done: Check,
  failed: CircleX,
  idle: Circle,
};
const toneColors: Record<Tone, string> = {
  needs: 'text-warn',
  running: 'text-accent',
  done: 'text-muted',
  failed: 'text-bad',
  idle: 'text-muted',
};
const toolIcons: Record<string, LucideIcon> = {
  read: FileText,
  edit: SquarePen,
  search: Search,
  execute: Terminal,
};

function State({ tone, label }: { tone: Tone; label: string }) {
  const Icon = toneIcons[tone];
  return (
    <span className={cn('flex shrink-0 items-center gap-1 text-xs', toneColors[tone])}>
      <Icon className={cn('size-3.5', tone === 'running' && 'motion-safe:animate-spin')} />
      {label}
    </span>
  );
}

function Steps({ title, steps, tools }: { title: string; steps: Step[]; tools?: boolean }) {
  if (!steps.length) return null;
  return (
    <section>
      <h4 className="pt-2 pb-1 text-xs font-semibold text-muted">{title}</h4>
      <ul className="flex flex-col gap-1">
        {steps.map((step) => {
          const Icon = tools ? (toolIcons[step.kind ?? ''] ?? Wrench) : undefined;
          return (
            <li key={step.id} className="flex items-start gap-2 text-sm">
              {Icon && <Icon className="mt-1 size-3.5 shrink-0 text-muted" />}
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block break-words',
                    step.tone === 'done' && 'text-muted',
                    tools && 'font-mono text-xs leading-5',
                  )}
                >
                  {step.title}
                </span>
                {step.reason && (
                  <span className="block text-xs whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
                    {step.reason}
                  </span>
                )}
              </span>
              <State tone={step.tone} label={step.status} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function FollowUps({ entries }: { entries: TaskView['followUps'] }) {
  if (!entries.length) return null;
  return (
    <section>
      <h4 className="pt-2 pb-1 text-xs font-semibold text-muted">Follow-ups</h4>
      <ul className="flex flex-col gap-1">
        {entries.map((entry) => (
          <li key={entry.id} className="flex items-start gap-2 text-sm">
            <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {entry.text}
            </span>
            <time dateTime={entry.time} className="shrink-0 text-xs text-muted">
              {new Date(entry.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </time>
            <State tone={entry.tone} label={entry.label} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function progress(task: TaskView): string {
  if (!task.plan.length) return task.agent;
  const done = task.plan.filter((step) => step.tone === 'done').length;
  return `${task.agent} · ${done} of ${task.plan.length} steps`;
}

/** The time of day, with the date once it is not today. */
function Since({ time }: { time: string }) {
  const date = new Date(time);
  const clock = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = date.toDateString() === new Date().toDateString();
  return (
    <span className="block text-xs text-muted">
      Since{' '}
      <time dateTime={time}>
        {today
          ? clock
          : `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock}`}
      </time>
    </span>
  );
}

function TaskCard({
  task,
  answer,
  transcript,
}: {
  task: TaskView;
  answer: Answer | undefined;
  transcript?: ReactNode;
}) {
  return (
    <details className="group border-b border-line py-1" open={task.tone !== 'done'}>
      <summary className="flex cursor-pointer list-none items-start gap-2 py-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          {task.topic && <Topic topic={task.topic} />}
          <span className="block text-sm font-semibold break-words">{task.title}</span>
          <span className="block text-xs text-muted [overflow-wrap:anywhere]">
            {progress(task)}
          </span>
          <span className="block text-xs text-muted">
            {executionRouteLabel[task.executionRoute]}
          </span>
          {task.ran && (
            <span className="block text-xs text-muted [overflow-wrap:anywhere]">{task.ran}</span>
          )}
          {task.waitingSince && <Since time={task.waitingSince} />}
          {task.note && <span className="block text-xs text-muted">{task.note}</span>}
        </span>
        <State tone={task.tone} label={task.status} />
        <ChevronDown className="size-4 shrink-0 -rotate-90 text-muted group-open:rotate-0" />
      </summary>
      <div className="flex flex-col gap-1 pb-3">
        {task.approvals.map((approval) => (
          <ApprovalCard key={approval.id} approval={approval} {...(answer ? { answer } : {})} />
        ))}
        {task.output && <Markdown text={task.output} className="text-sm break-words" />}
        {transcript}
        <FollowUps entries={task.followUps} />
        <Steps title="Plan" steps={task.plan} />
        <Steps title="Tools" steps={task.tools} tools />
        <Steps title="Subagents" steps={task.subagents} />
        {task.truncated && (
          <p className="pt-2 text-xs text-muted">Only part of the activity is shown.</p>
        )}
      </div>
    </details>
  );
}

function VoiceTools({ tools, every }: { tools: VoiceToolView[]; every: BrowserEnv['every'] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => every(1000, () => setNow(Date.now())), [every]);
  return (
    <section aria-label="Running voice tools" className="border-b border-line pb-3">
      <h3 className="py-2 text-sm font-semibold">Running voice tools</h3>
      <ul className="flex flex-col gap-2">
        {tools.map(({ id, name, label, startedAt }) => (
          <li key={id} className="flex items-start gap-2">
            <Wrench className="mt-0.5 size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 text-sm break-words" title={name}>
              {label}
            </span>
            <State
              tone="running"
              label={`${Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000))} s`}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

type Visit = (event: MouseEvent<HTMLAnchorElement>) => void;

function ActivityLink({ row, visit }: { row: RecordedActivity; visit: Visit }) {
  return (
    <a
      href={`#${row.target}`}
      onClick={visit}
      className="flex min-h-11 w-fit items-center gap-1 text-sm text-muted underline hover:text-ink"
    >
      {row.result ? 'View result' : 'View in transcript'}
      <ArrowUpRight className="size-3.5" aria-hidden="true" />
    </a>
  );
}

/** The history rows, with every open or just ended task that the loaded history does not show. */
function withRemote(rows: RecordedActivity[], remote: RemoteTasks): RecordedActivity[] {
  const known = new Map(rows.map((row) => [row.id, row]));
  const ended = [...remote.ended.values()].map(({ task }) => task);
  const missing = [...new Map([...ended, ...remote.tasks].map((task) => [task.callId, task]))]
    .map(([, task]) => task)
    .filter((task) => !known.has(task.callId))
    .map((task) => ({
      id: task.callId,
      title: task.tool.replace(/_+/g, ' '),
      source: task.server,
      status: task.state === 'input_required' ? 'Needs input' : 'Waiting for reply',
      result: false,
    }));
  return [...missing, ...rows];
}

/** An unselected conversation gets no events, so the answer to "End task" names the outcome. */
function withEnd(row: RecordedActivity, remote: RemoteTasks): RecordedActivity {
  const status = remote.ended.get(row.id)?.status;
  return status && status !== 'unavailable' ? { ...row, status: endLabels[status] } : row;
}

const endLabels = {
  cancelled: 'Cancelled',
  completed: 'Done',
  failed: 'Failed',
  expired: 'Expired',
  unknown: 'Unknown',
};

function RecordedRows({
  rows,
  visit,
  remote,
}: {
  rows: RecordedActivity[];
  visit: Visit;
  remote: RemoteTasks;
}) {
  return (
    <ul>
      {withRemote(rows, remote)
        .map((row) => withEnd(row, remote))
        .map((row) => (
          <li key={row.id} className="border-b border-line pt-3">
            {row.topic && <Topic topic={row.topic} />}
            <p className="text-sm font-semibold [overflow-wrap:anywhere]">{row.title}</p>
            <p className="text-xs text-muted [overflow-wrap:anywhere]">
              {[row.source, row.status].filter(Boolean).join(' · ')}
            </p>
            {row.executionRoute && (
              <p className="text-xs text-muted">{executionRouteLabel[row.executionRoute]}</p>
            )}
            {row.target && <ActivityLink row={row} visit={visit} />}
            <RemoteControls row={row} remote={remote} />
          </li>
        ))}
    </ul>
  );
}

function RemoteControls({ row, remote }: { row: RecordedActivity; remote: RemoteTasks }) {
  const task = remote.tasks.find(({ callId }) => callId === row.id);
  return task ? <RemoteTaskControls task={task} remote={remote} /> : null;
}

interface OtherActivity {
  title: string | undefined;
  summary: string;
  open: () => void;
}

function Elsewhere({ title, summary, open }: OtherActivity) {
  return (
    <section
      className="mb-4 border-b border-line pb-3"
      aria-label="Activity in the selected conversation"
    >
      <h3 className="text-xs font-semibold text-muted">Selected conversation</h3>
      {title && <p className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</p>}
      <p className="mt-1 text-sm [overflow-wrap:anywhere]">{summary}</p>
      <Button size="md" variant="outline" className="mt-2" onClick={open}>
        Open selected conversation
      </Button>
    </section>
  );
}

export function TasksPanel({
  board,
  every,
  answer,
  close,
  title,
  loading,
  historyFailed,
  recorded,
  remote,
  other,
  heading,
  visit,
  narrow,
}: {
  narrow: boolean;
  board: Board;
  every: BrowserEnv['every'];
  answer: Answer | undefined;
  close: () => void;
  title: string;
  loading: boolean;
  historyFailed: boolean;
  recorded: RecordedActivity[];
  remote: RemoteTasks;
  other: OtherActivity | undefined;
  heading: Ref<HTMLHeadingElement>;
  visit: Visit;
}) {
  return (
    <aside aria-label="Tasks" className="flex min-h-0 flex-1 flex-col">
      <SideHead title="Tasks" narrow={narrow} close={close} heading={heading} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {other && <Elsewhere {...other} />}
        {title && (
          <p className="mb-2 text-sm [overflow-wrap:anywhere]">
            {other && <span className="text-muted">Viewing: </span>}
            <span className="font-medium">{title}</span>
          </p>
        )}
        {board.loose.map((approval) => (
          <div key={approval.id} className="space-y-1.5">
            <p className="text-sm wrap-anywhere text-muted">From {approval.source || 'an agent'}</p>
            <ApprovalCard approval={approval} {...(answer ? { answer } : {})} />
          </div>
        ))}
        {board.voiceTools.length > 0 && <VoiceTools tools={board.voiceTools} every={every} />}
        {board.tasks.map((task) => {
          const row = recorded.find(({ id }) => id === task.id);
          return (
            <TaskCard
              key={task.id}
              task={task}
              answer={answer}
              transcript={row && <ActivityLink row={row} visit={visit} />}
            />
          );
        })}
        <RecordedRows
          rows={recorded.filter((row) => !board.tasks.some((task) => task.id === row.id))}
          visit={visit}
          remote={remote}
        />
        {!board.tasks.length &&
          !board.loose.length &&
          !board.voiceTools.length &&
          !recorded.length &&
          !remote.tasks.length && (
            <p className="text-sm text-muted">{emptyActivity({ title, loading, historyFailed })}</p>
          )}
      </div>
    </aside>
  );
}

function emptyActivity({
  title,
  loading,
  historyFailed,
}: {
  title: string;
  loading: boolean;
  historyFailed: boolean;
}) {
  if (!title) return 'Open a conversation to see its tasks.';
  if (loading) return 'Loading tasks from the conversation…';
  if (historyFailed) return 'Tasks from this conversation could not be loaded.';
  return 'No tasks yet in this conversation.';
}
