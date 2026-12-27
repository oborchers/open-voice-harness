import type { JsonValue, McpTaskTarget } from '@ovh/core/contracts';
import type { McpClient } from '@ovh/tools';
import { parseId } from '@ovh/core/contracts';
import { RemoteMcpTasks } from '../../packages/server/src/bootstrap/remote-mcp-tasks';
import { messagesFixture } from './messages-fixture';

export const target: McpTaskTarget = {
  server: 'fixture',
  endpoint: 'fixture-endpoint',
  account: 'original',
  tool: 'ask_session',
};
export const hour = 60 * 60 * 1000;
export const minute = 60 * 1000;

type Status = 'working' | 'input_required' | 'completed' | 'cancelled' | 'unavailable' | 'rejected';
const answer = { content: [{ type: 'text', text: 'Done.' }] };

/** A peer whose answers, cancel reply and latency a test sets. */
export function peer() {
  const state = {
    status: 'working' as Status,
    cancel: 'ok' as 'ok' | 'unavailable' | 'rejected',
    cancels: 0,
    requests: [] as { id: string; at: number }[],
    held: undefined as (() => void) | undefined,
    hold: false,
    inCall: false,
  };
  return state;
}

type TaskClient = Pick<
  McpClient,
  'taskAccount' | 'taskEndpoint' | 'getTask' | 'repeatTask' | 'cancelTask' | 'redact'
>;
type Reply = Awaited<ReturnType<McpClient['getTask']>>;

export function remoteFixture(f = messagesFixture(), remote = peer()) {
  const reply = (taskId: string, status: Status): Reply => {
    if (status === 'unavailable') return { status };
    if (status === 'rejected') return { status, code: -32602, message: 'Task not found' };
    const times = { createdAt: f.clock.now(), lastUpdatedAt: f.clock.now(), ttlMs: null };
    const task = {
      ...times,
      status,
      taskId,
      resultType: 'complete',
      ...(status === 'completed' ? { result: answer } : {}),
      ...(status === 'input_required' ? { inputRequests: {} } : {}),
    };
    return { status: 'ok', task: task as Extract<Reply, { status: 'ok' }>['task'] };
  };
  const client: TaskClient = {
    taskAccount: () => target.account,
    taskEndpoint: () => target.endpoint,
    getTask: async (taskId: string) => {
      remote.requests.push({ id: taskId, at: Date.parse(f.clock.now()) });
      const status = remote.status;
      if (remote.hold) await new Promise<void>((resolve) => (remote.held = resolve));
      return reply(taskId, status);
    },
    repeatTask: () => Promise.resolve({ status: 'unavailable' as const }),
    cancelTask: () => {
      remote.cancels++;
      return Promise.resolve(remote.cancel);
    },
    redact: (value: unknown) => structuredClone(value) as JsonValue,
  };
  const tasks = new RemoteMcpTasks({ ...f, client: () => client });
  const call = (index: number) => parseId('call', `call_${String(index).padStart(26, '0')}`);
  const settle = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  };
  return {
    ...f,
    tasks,
    remote,
    call,
    add(index: number, pollIntervalMs = 5000) {
      const id = call(index);
      f.store.putRecord({
        id,
        sessionId: f.sessionId,
        state: 'running',
        data: {
          scope: 'live:provider',
          providerCallId: String(index),
          providerGen: 1,
          name: 'ask_session',
          input: {},
        },
      });
      tasks.accept(id, target, {
        taskId: `task-${index}`,
        createdAt: f.clock.now(),
        ttlMs: null,
        pollIntervalMs,
      });
      return id;
    },
    state: (index = 1) => f.store.remoteMcp.read(f.sessionId, call(index))?.data.remoteTask,
    events: () => f.store.events(0).length,
    settle,
    /** Runs the clock in steps, so that every answer arrives before the next timer. */
    async run(ms: number, step = 1000) {
      for (let elapsed = 0; elapsed < ms; elapsed += step) {
        f.time.advance(Math.min(step, ms - elapsed));
        await settle();
      }
    },
  };
}
