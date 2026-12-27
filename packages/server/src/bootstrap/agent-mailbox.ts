import type { AgentTasks, MailboxTaker, Store } from '@ovh/core';
import { agentTurn } from './agent-turn';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentReportInput,
  AgentReportResult,
  AgentTakeResult,
  RuntimeConfig,
  SessionId,
  Task,
  TaskId,
  TakenAgentTask,
} from '@ovh/core/contracts';
import { JobAccessError } from '../ingress/mcp-jobs';
import type { AgentMailbox } from '../ingress/mailbox-api';

interface MailboxPorts {
  store: Store;
  folder: string;
  profile: RuntimeConfig['profile'];
  use<R>(id: SessionId, operation: (runtime: { agentControl: { agents: AgentTasks } }) => R): R;
  /** Whether a task may start now, such as another program's task during a call. */
  ready(id: TaskId): boolean;
}

/** Hands the waiting tasks of a folder to the sessions of their agent. */
export function agentMailbox(ports: MailboxPorts): AgentMailbox {
  const mailbox = takeAndReport(ports);
  return {
    ...mailbox,
    turn: agentTurn({
      store: ports.store,
      folder: ports.folder,
      noAnswer: ports.profile.strings['agent_no_answer'] ?? '',
      take: (...args) => mailbox.take(...args).task,
      agents: (task, operation) =>
        ports.use(task.sessionId, (runtime) => operation(runtime.agentControl.agents)),
    }),
  };
}

function takeAndReport(ports: MailboxPorts): Omit<AgentMailbox, 'turn'> {
  const { store, folder } = ports;
  const id = (task: Task) => parseId('task', task.id);
  return {
    agentFor: (sender) =>
      Object.entries(ports.profile.agents ?? {}).find(
        ([name, agent]) => agent.backend === 'pull' && (agent.sender ?? name) === sender,
      )?.[0],
    take: (agent: string, by: MailboxTaker, holder: string): AgentTakeResult =>
      store.transaction(() => {
        const open = store.mailbox.open(folder).filter((task) => task.data.agent === agent);
        const held = open.find(
          (task) => task.state !== 'queued' && task.data['backendSessionId'] === holder,
        );
        if (held) return { task: taken(store, held) };
        for (const task of open) {
          if (task.state !== 'queued' || !ports.ready(id(task))) continue;
          const mine = ports.use(task.sessionId, (runtime) =>
            runtime.agentControl.agents.take(id(task), holder, by),
          );
          if (mine) return { task: taken(store, task) };
        }
        return { task: null };
      }),
    report: (agent: string, input: AgentReportInput): AgentReportResult => {
      const task = store.record(parseId('task', input.task_id));
      if (
        !task ||
        !('conversationId' in task) ||
        !task.data.mailbox ||
        task.data.agent !== agent ||
        task.data['backendSessionId'] !== input.holder ||
        store.session(task.sessionId).folder !== folder
      )
        throw new JobAccessError(404);
      const result = ports.use(task.sessionId, (runtime) =>
        runtime.agentControl.agents.report(id(task), input.outcome, input.text),
      );
      return { task_id: id(task), state: result.state, output: result.output };
    },
  };
}

function taken(store: Store, task: Task): TakenAgentTask {
  const { data } = task;
  const taskId = parseId('task', task.id);
  return {
    task_id: taskId,
    agent: data.agent,
    conversation_id: task.conversationId,
    prompt: store.mailbox.prompt(task.sessionId, taskId),
    files: (data['attachments'] ?? []) as string[],
    ...(data.topic ? { topic: data.topic } : {}),
    created_at: data['createdAt'] as string,
  };
}
