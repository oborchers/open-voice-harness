import { useEffect, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import {
  Check,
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
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Board, Step, TaskView, Tone, VoiceToolView } from '../state/tasks';
import { executionRouteLabel } from '../state/agent-execution';
import { ApprovalCard } from './approval-card';
import type { Answer } from './approval-card';
import { IconButton } from './button';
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
              <span
                className={cn(
                  'min-w-0 flex-1 break-words',
                  step.tone === 'done' && 'text-muted',
                  tools && 'font-mono text-xs leading-5',
                )}
              >
                {step.title}
              </span>
              <State tone={step.tone} label={step.status} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function progress(task: TaskView): string {
  if (!task.plan.length) return task.agent;
  const done = task.plan.filter((step) => step.tone === 'done').length;
  return `${task.agent} · ${done} of ${task.plan.length} steps`;
}

function TaskCard({ task, answer }: { task: TaskView; answer: Answer | undefined }) {
  return (
    <details className="group border-b border-line py-1" open={task.tone !== 'done'}>
      <summary className="flex cursor-pointer list-none items-start gap-2 py-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold break-words">{task.title}</span>
          <span className="block text-xs text-muted [overflow-wrap:anywhere]">
            {progress(task)}
          </span>
          <span className="block text-xs text-muted">
            {executionRouteLabel[task.executionRoute]}
          </span>
        </span>
        <State tone={task.tone} label={task.status} />
        <ChevronDown className="size-4 shrink-0 -rotate-90 text-muted group-open:rotate-0" />
      </summary>
      <div className="flex flex-col gap-1 pb-3">
        {task.approvals.map((approval) => (
          <ApprovalCard key={approval.id} approval={approval} {...(answer ? { answer } : {})} />
        ))}
        {task.output && <p className="whitespace-pre-wrap break-words text-sm">{task.output}</p>}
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

export function TasksPanel({
  board,
  every,
  answer,
  close,
}: {
  board: Board;
  every: BrowserEnv['every'];
  answer: Answer | undefined;
  close: () => void;
}) {
  return (
    <aside aria-label="Tasks" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 items-center justify-between pr-2 pl-4">
        <h2 className="text-base font-semibold">Tasks</h2>
        <IconButton label="Close tasks" onClick={close}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
        {board.loose.map((approval) => (
          <ApprovalCard key={approval.id} approval={approval} {...(answer ? { answer } : {})} />
        ))}
        {board.voiceTools.length > 0 && <VoiceTools tools={board.voiceTools} every={every} />}
        {board.tasks.map((task) => (
          <TaskCard key={task.id} task={task} answer={answer} />
        ))}
        {!board.tasks.length && !board.loose.length && !board.voiceTools.length && (
          <p className="text-sm text-muted">
            No tasks yet. Ask for work in the conversation and it appears here.
          </p>
        )}
      </div>
    </aside>
  );
}
