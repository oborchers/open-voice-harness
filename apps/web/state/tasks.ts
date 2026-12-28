import { plainMcpServer } from '@ovh/core/contracts';
import type { ActiveVoiceTool, AgentExecutionRoute, Request, Task } from '@ovh/core/contracts';
import { approvalView } from './approvals';
import type { ApprovalView } from './approvals';
import { fields, list, text } from './json';

export type Tone = 'needs' | 'running' | 'done' | 'failed' | 'idle';
export interface Step {
  id: string;
  title: string;
  status: string;
  tone: Tone;
  kind?: string;
  /** Why a tool of an agent failed, as the agent told it. */
  reason?: string;
}
interface FollowUpView {
  id: string;
  text: string;
  time: string;
  label: string;
  tone: Tone;
}
export interface TaskView {
  id: string;
  title: string;
  /** The sender's name for the subject. */
  topic?: string;
  agent: string;
  executionRoute: AgentExecutionRoute;
  /** Text added while the task ran, oldest first. */
  followUps: FollowUpView[];
  status: string;
  tone: Tone;
  /** Since when a task waits for a running session. */
  waitingSince?: string;
  /** What the state of such a task means. */
  note?: string;
  plan: Step[];
  tools: Step[];
  subagents: Step[];
  truncated: boolean;
  approvals: ApprovalView[];
  output?: string;
  /** The model and effort the agent reported for this task. */
  ran?: string;
}
const taskStates: Record<Task['state'], [string, Tone]> = {
  queued: ['Queued', 'idle'],
  accepted: ['Starting', 'running'],
  starting: ['Starting', 'running'],
  running: ['Running', 'running'],
  waiting_input: ['Needs you', 'needs'],
  cancel_requested: ['Stopping', 'running'],
  completed: ['Done', 'done'],
  failed: ['Failed', 'failed'],
  cancelled: ['Cancelled', 'idle'],
  unknown: ['Unknown', 'idle'],
};
const stepStates: Record<string, [string, Tone]> = {
  pending: ['To do', 'idle'],
  in_progress: ['In progress', 'running'],
  running: ['Running', 'running'],
  completed: ['Done', 'done'],
  failed: ['Failed', 'failed'],
  cancelled: ['Cancelled', 'idle'],
  unknown: ['Unknown', 'idle'],
};
/** An observation of an ended or lost task never claims that something still runs. */
function step(id: string, title: string, status: string, current: boolean, kind?: string): Step {
  const [label, tone] = stepStates[status] ?? stepStates['unknown']!;
  const stale = !current && tone === 'running';
  return {
    id,
    title,
    status: stale ? 'Last seen running' : label,
    tone: stale ? 'idle' : tone,
    ...(kind ? { kind } : {}),
  };
}
function observed(activity: Record<string, unknown>) {
  const current = activity['freshness'] === 'current';
  return {
    plan: list(activity['plan']).map((entry, index) =>
      step(String(index), text(entry['content']), text(entry['status']), current),
    ),
    tools: list(activity['toolCalls'])
      // A subagent has its own row, which carries no reason.
      .filter((call) => !call['isSubagent'] || call['failureReason'])
      .map((call) => ({
        ...step(
          text(call['toolCallId']),
          text(call['title']) || text(call['name']),
          text(call['status']),
          current,
          text(call['kind']),
        ),
        ...(call['failureReason'] ? { reason: text(call['failureReason']) } : {}),
      })),
    subagents: list(activity['subagents']).map((child) =>
      step(text(child['id']), text(child['title']), text(child['status']), current),
    ),
    truncated: activity['truncated'] === true,
  };
}
const followUpStates: Record<string, [string, Tone]> = {
  sending: ['Sending', 'running'],
  accepted: ['Sent', 'done'],
  rejected: ['Not accepted', 'failed'],
  unknown: ['Unknown', 'idle'],
};
function followUpViews(task: Task): FollowUpView[] {
  return (task.data.followUps ?? []).map(({ time, outcome, text }, index) => {
    const [label, tone] = followUpStates[outcome]!;
    return { id: String(index), text, time, label, tone };
  });
}
function ranLabel(value: unknown): string {
  const ran = fields(value);
  const model = text(ran['modelName']) || text(ran['model']);
  const effort = text(ran['effort']);
  if (!model || !effort) return '';
  return [
    model === 'not reported' ? 'Model not reported' : model,
    effort === 'not reported' ? 'effort not reported' : `${effort} effort`,
  ].join(' · ');
}
/** A task that a session takes itself has states that the general words would hide. */
function sessionTask({ state, data }: Task) {
  if (!data.mailbox) return {};
  if (state === 'queued')
    return {
      status: 'Waits for your session',
      ...(data['createdAt'] ? { waitingSince: text(data['createdAt']) } : {}),
    };
  if (state === 'failed' && !data['backendSessionId'])
    return { status: 'Not picked up', note: 'No session took it in time, so nothing was started.' };
  if (state === 'unknown')
    return {
      status: 'Outcome unknown',
      note: 'A session took it, and OVH can’t tell how it ended. Check that session before you ask again.',
    };
  return {};
}

function taskView(task: Task, approvals: ApprovalView[]): TaskView {
  const ran = ranLabel(task.data['ran']);
  const output = task.state === 'running' ? text(task.data['output']) : '';
  const [status, tone] = approvals.length ? taskStates.waiting_input : taskStates[task.state];
  return {
    id: task.id,
    title: task.data.title,
    ...(task.data.topic ? { topic: task.data.topic } : {}),
    agent: task.data.agent,
    executionRoute: task.data.executionRoute ?? 'unknown',
    status,
    tone,
    ...sessionTask(task),
    followUps: followUpViews(task),
    ...observed(fields(task.data['activity'])),
    ...(output ? { output } : {}),
    ...(ran ? { ran } : {}),
    approvals,
  };
}
const builtinToolLabels = new Map([
  ['bash', 'Run command'],
  ['read', 'Read file'],
  ['write', 'Write file'],
  ['edit', 'Edit file'],
  ['glob', 'Find files'],
  ['grep', 'Search files'],
  ['web_fetch', 'Open web page'],
  ['web_search', 'Search the web'],
  ['mcp_discover', 'Search tools'],
]);

export type VoiceToolView = ActiveVoiceTool & { label: string };

function words(name: string): string {
  return name.replace(/_+/g, ' ');
}

function voiceToolLabel(name: string): string {
  const server = plainMcpServer(name);
  if (server) return `${words(server)}: ${words(name.slice(server.length + 2))}`;
  return builtinToolLabels.get(name) ?? words(name);
}

export interface Board {
  tasks: TaskView[];
  /** Open requests that belong to no task. */
  loose: ApprovalView[];
  waiting: number;
  /** What takes long or needs the user. A voice tool does neither, so it is not named here. */
  summary: string;
  voiceTools: VoiceToolView[];
}
function summary(tasks: TaskView[], approvals: ApprovalView[]): string {
  const [first] = approvals;
  if (first) {
    const owner = tasks.find((task) => task.id === first.taskId)?.agent ?? 'An agent';
    return `${owner} is waiting for ${first.kind === 'permission' ? 'approval' : 'an answer'}`;
  }
  const running = tasks.filter((task) => task.tone === 'running');
  if (running.length === 1) return `${running[0]!.agent} is working: ${running[0]!.title}`;
  if (running.length > 1) return `${running.length} tasks are running`;
  return '';
}
/** Newest first, with everything that needs the user on top. */
export function taskBoard(
  tasks: Record<string, Task>,
  requests: Record<string, Request>,
  activeVoiceTools: Record<string, ActiveVoiceTool> = {},
): Board {
  const approvals = Object.values(requests)
    .map(approvalView)
    .filter((value): value is ApprovalView => !!value);
  const views = Object.values(tasks)
    .sort((a, b) => b.id.localeCompare(a.id))
    .map((task) =>
      taskView(
        task,
        approvals.filter((approval) => approval.taskId === task.id),
      ),
    )
    .sort((a, b) => Number(b.tone === 'needs') - Number(a.tone === 'needs'));
  const voiceTools = Object.values(activeVoiceTools).map((tool) => ({
    ...tool,
    label: voiceToolLabel(tool.name),
  }));
  return {
    tasks: views,
    voiceTools,
    loose: approvals.filter((approval) => !approval.taskId || !tasks[approval.taskId]),
    waiting: approvals.length,
    summary: summary(views, approvals),
  };
}
