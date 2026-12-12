import { approvalTarget } from '../../packages/server/src/platform/approval-target';
import { AcpAgent } from '@ovh/agents';
import type {
  AgentChannelEvents,
  AgentEvent,
  AgentLaunch,
  AgentSubmission,
  JsonValue,
  Scheduler,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { conversationId, taskText } from '@ovh/core';
import { clock } from './helpers';

export const agentId = parseId('agt', 'agt_' + '1'.repeat(26));
export const taskId = parseId('task', 'task_' + '2'.repeat(26));
const sessionId = parseId('ses', 'ses_' + '3'.repeat(26));
export const launch: AgentLaunch = {
  agentId,
  cwd: '/test',
  command: 'test-acp',
  args: [],
  rules: [],
  skills: [],
  mcpServers: [],
};
export const submission: AgentSubmission = {
  agentId,
  taskId,
  sessionId,
  conversationId: conversationId(sessionId),
  prompt: taskText('Run tests'),
  idempotencyKey: 'one',
};
export function timers() {
  const jobs = new Map<() => void, number>();
  const scheduler: Scheduler = {
    after: (ms, work) => {
      jobs.set(work, ms);
      return () => {
        jobs.delete(work);
      };
    },
  };
  return {
    scheduler,
    fire: () => {
      const active = [...jobs.keys()];
      jobs.clear();
      active.forEach((job) => job());
    },
    fireAfter: (ms: number) => {
      for (const [work, delay] of [...jobs])
        if (delay === ms) {
          jobs.delete(work);
          work();
        }
    },
    jobs,
  };
}
export function scriptedAgent(
  options: {
    init?: JsonValue;
    created?: JsonValue;
    silent?: boolean;
    silentNew?: boolean;
    scheduler?: Scheduler;
  } = {},
) {
  const timer = timers();
  const channels: {
    events: AgentChannelEvents;
    sent: { [key: string]: JsonValue }[];
    closed: boolean;
  }[] = [];
  let next = 0;
  const backend = new AcpAgent({
    approvalTarget,
    agentId,
    clock,
    scheduler: options.scheduler ?? timer.scheduler,
    ids: { next: (prefix) => `${prefix}_${(++next).toString().padStart(26, '0')}` },
    process: {
      open: (_launch, events) => {
        const channel = { events, sent: [] as { [key: string]: JsonValue }[], closed: false };
        channels.push(channel);
        return Promise.resolve({
          close: () => {
            channel.closed = true;
          },
          send: (line) => {
            const value = JSON.parse(line) as { [key: string]: JsonValue };
            channel.sent.push(value);
            if (options.silent) return;
            if (value['method'] === 'initialize')
              queueMicrotask(() =>
                events.line(
                  JSON.stringify({
                    id: value['id'],
                    result: options.init ?? {
                      protocolVersion: 1,
                      agentInfo: { version: '2.13.0' },
                    },
                  }),
                ),
              );
            if (value['method'] === 'session/new' && !options.silentNew)
              queueMicrotask(() =>
                events.line(
                  JSON.stringify({
                    id: value['id'],
                    result: options.created ?? { sessionId: 'backend-session' },
                  }),
                ),
              );
          },
        });
      },
    },
  });
  const events: AgentEvent[] = [];
  backend.subscribe((event) => events.push(event));
  const receive = (value: object) => channels.at(-1)!.events.line(JSON.stringify(value));
  const update = (value: JsonValue) =>
    receive({ method: 'session/update', params: { sessionId: 'backend-session', update: value } });
  const request = (method: string, params: object, id = 99) =>
    receive({ id, method, params: { sessionId: 'backend-session', ...params } });
  const finish = async (reason = 'end_turn') => {
    const prompt = channels.at(-1)!.sent.find((value) => value['method'] === 'session/prompt')!;
    receive({ id: prompt['id'], result: { stopReason: reason } });
    await flush();
  };
  return { backend, events, channels, receive, update, request, finish, timer };
}
export async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
