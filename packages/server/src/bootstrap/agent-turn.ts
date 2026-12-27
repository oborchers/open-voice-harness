import type { MailboxTaker, Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { AgentTurnInput, TakenAgentTask, Task, TaskId } from '@ovh/core/contracts';
import type { AgentTasks } from '@ovh/core';

interface TurnPorts {
  store: Store;
  folder: string;
  /** What the user learns about a task whose session sends no answer. */
  noAnswer: string;
  take(agent: string, by: MailboxTaker, holder: string): TakenAgentTask | null;
  agents<R>(task: Task, operation: (agents: AgentTasks) => R): R;
}

/** What OVH only remembers until it stops. It holds no text of a session. */
interface Memory {
  /** Sessions that the person at the desk lets take tasks, as token and holder. */
  listening: Set<string>;
  /** Background work that already ran when a task was handed over. */
  background: Map<string, Set<string>>;
  /** The last reply per session, so the same call again gets the same one. */
  replies: Map<string, { request: string; turn: string; task?: TakenAgentTask | undefined }>;
}

/** Kept per store, because applying settings builds the services again. */
const memories = new WeakMap<Store, Memory>();
function memoryOf(store: Store): Memory {
  const memory = memories.get(store) ?? {
    listening: new Set(),
    background: new Map(),
    replies: new Map(),
  };
  memories.set(store, memory);
  return memory;
}

/**
 * The two moments of a session's turn. A task is answered only by a reply of the turn it was
 * handed to, so nothing else a session says can ever close it.
 */
export function agentTurn(ports: TurnPorts) {
  const memory = memoryOf(ports.store);
  return (
    agent: string,
    by: MailboxTaker,
    input: AgentTurnInput,
    request: string,
  ): TakenAgentTask | undefined =>
    ports.store.transaction(() => {
      const session = `${by.token}\n${input.holder}`;
      const held = ports.store.mailbox.held(ports.folder, agent, input.holder);
      if (input.event === 'start') {
        if (takes(input)) memory.listening.add(session);
        else started(ports, held, input);
        return undefined;
      }
      const last = memory.replies.get(session);
      if (last?.request === request && last.turn === input.turn) return last.task;
      if (!ended(ports, memory, held, input) || !memory.listening.has(session)) return undefined;
      const task = ports.take(agent, by, input.holder) ?? undefined;
      if (task) handedOver(ports, memory, task, input);
      memory.replies.set(session, { request, turn: input.turn, task });
      return task;
    });
}

function takes({ text, take }: AgentTurnInput): boolean {
  if (!take) return false;
  const [command = ''] = text.trimStart().split(/\s/, 1);
  return /^[/$]/.test(command) && command.slice(1).split(':').at(-1) === take;
}

/** The session got input. Unless the program wrote it itself, the person took over. */
function started(ports: TurnPorts, held: Task[], input: AgentTurnInput): void {
  const own = input.automatic !== undefined && input.text.startsWith(input.automatic);
  for (const task of held) {
    const turn = task.data.mailbox?.turn;
    // Without a turn, no hook handed the task over. A continuation keeps its turn.
    if (!turn || turn === input.turn) continue;
    ports.agents(task, (agents) =>
      agents.mailbox.turn(parseId('task', task.id), own ? input.turn : ''),
    );
    if (!own) unanswered(ports, task);
  }
}

/** Answers the task of this turn. False while the session still works on it. */
function ended(ports: TurnPorts, memory: Memory, held: Task[], input: AgentTurnInput): boolean {
  for (const task of held) {
    const id = parseId('task', task.id);
    const turn = task.data.mailbox?.turn;
    if (turn === undefined) continue;
    if (turn !== input.turn) {
      // Its turn is gone, so no later reply can safely be matched to it.
      if (turn) unanswered(ports, task);
      continue;
    }
    if (ports.store.mailbox.asking(task.sessionId, id) || startedWork(memory, id, input))
      return false;
    if (input.text) ports.agents(task, (agents) => agents.report(id, 'completed', input.text));
    else unanswered(ports, task);
    memory.background.delete(id);
  }
  return true;
}

function unanswered(ports: TurnPorts, task: Task): void {
  if (task.state === 'unknown') return;
  ports.agents(task, (agents) =>
    agents.report(parseId('task', task.id), 'unknown', ports.noAnswer),
  );
}

function handedOver(
  ports: TurnPorts,
  memory: Memory,
  taken: TakenAgentTask,
  input: AgentTurnInput,
): void {
  const id = parseId('task', taken.task_id);
  const task = ports.store.record(id) as Task;
  ports.agents(task, (agents) => agents.mailbox.turn(id, input.turn));
  memory.background.set(id, new Set(running(input.background)));
}

/** Work that the task itself started, such as a sub-agent or an open question. */
function startedWork(memory: Memory, id: TaskId, input: AgentTurnInput): boolean {
  const before = memory.background.get(id);
  return before !== undefined && running(input.background).some((work) => !before.has(work));
}

function running(background = ''): string[] {
  try {
    const list: unknown = JSON.parse(background || '[]');
    return Array.isArray(list) ? list.map((work) => String((work as { id?: unknown }).id)) : [];
  } catch {
    return [];
  }
}
