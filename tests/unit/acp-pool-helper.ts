import { AcpPool, AcpAdmission } from '@ovh/agents';
import type { AgentChannelEvents, AgentEvent, AgentProcess, JsonValue } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { agentId, launch, submission, timers, flush } from './agent-helper';
import { clock } from './helpers';

export function poolPeer(
  options: {
    admission?: AcpAdmission;
    maxConcurrentTasks?: number;
    queueLimit?: number;
    silent?: boolean;
    startTimeoutMs?: number;
    invalid?: boolean;
    closedProof?: boolean;
    info?: JsonValue;
    process?: AgentProcess;
    /** Offers the steering extension in its initialize answer. */
    steering?: boolean;
    operationTimeoutMs?: number;
  } = {},
) {
  const timer = timers();
  let sequence = 0;
  const channels: {
    events: AgentChannelEvents;
    sent: Record<string, JsonValue>[];
    closed: boolean;
    exit: () => void;
  }[] = [];
  const process: AgentProcess = options.process ?? {
    open: (_launch, events) => {
      let exited: () => void = () => {};
      const closed = new Promise<void>((resolve) => {
        exited = resolve;
      });
      const index = channels.length;
      const channel = {
        events,
        sent: [] as Record<string, JsonValue>[],
        closed: false,
        exit: exited,
      };
      channels.push(channel);
      return Promise.resolve({
        ...(options.closedProof ? { closed } : {}),
        close: () => {
          channel.closed = true;
        },
        send: (line) => {
          const call = JSON.parse(line) as Record<string, JsonValue>;
          channel.sent.push(call);
          if (options.silent) return;
          if (call['method'] === 'initialize')
            queueMicrotask(() =>
              events.line(
                JSON.stringify({
                  id: call['id'],
                  result: {
                    protocolVersion: options.invalid ? 2 : 1,
                    agentInfo: options.info,
                    ...(options.steering ? { _meta: { steering: { supported: true } } } : {}),
                  },
                }),
              ),
            );
          if (call['method'] === 'session/new')
            queueMicrotask(() =>
              events.line(
                JSON.stringify({
                  id: call['id'],
                  result: { sessionId: `session-${index}` },
                }),
              ),
            );
        },
      });
    },
  };
  const backend = new AcpPool({
    agentId,
    process,
    clock,
    ids: { next: (prefix) => `${prefix}_${(++sequence).toString().padStart(26, '0')}` },
    scheduler: timer.scheduler,
    admission: options.admission ?? new AcpAdmission(),
    ...(options.maxConcurrentTasks === undefined
      ? {}
      : { maxConcurrentTasks: options.maxConcurrentTasks }),
    ...(options.queueLimit === undefined ? {} : { queueLimit: options.queueLimit }),
  });
  const events: AgentEvent[] = [];
  backend.subscribe((event) => events.push(event));
  const receive = (index: number, value: object) =>
    channels[index]!.events.line(JSON.stringify(value));
  const update = (index: number, text: string) =>
    receive(index, {
      method: 'session/update',
      params: {
        sessionId: `session-${index}`,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        },
      },
    });
  const request = (index: number) =>
    receive(index, {
      id: 99,
      method: 'elicitation/create',
      params: {
        sessionId: `session-${index}`,
        mode: 'form',
        message: `Question ${index}`,
        requestedSchema: { type: 'object', properties: {} },
      },
    });
  const settle = async () => {
    for (let i = 0; i < 10; i++) await flush();
  };
  const finish = async (index: number, reason = 'end_turn') => {
    const prompt = channels[index]!.sent.find((call) => call['method'] === 'session/prompt')!;
    receive(index, { id: prompt['id'], result: { stopReason: reason } });
    await settle();
  };
  const input = (n: number) => ({
    ...submission,
    taskId: parseId('task', `task_${n.toString().padStart(26, '0')}`),
    idempotencyKey: `key-${n}`,
  });
  const connect = () =>
    backend.startAgent({
      ...launch,
      ...(options.startTimeoutMs === undefined ? {} : { startTimeoutMs: options.startTimeoutMs }),
      ...(options.operationTimeoutMs === undefined
        ? {}
        : { operationTimeoutMs: options.operationTimeoutMs }),
    });
  return {
    backend,
    channels,
    timer,
    events,
    receive,
    update,
    request,
    finish,
    input,
    connect,
    settle,
  };
}
