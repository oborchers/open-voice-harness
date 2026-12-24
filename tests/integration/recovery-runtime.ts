// Disposable runtime controlled by the parent test. SIGKILL deliberately skips close().
import { answerArgs } from '../fixtures/tool-args';
import { createInterface } from 'node:readline';
import { appendFileSync, writeSync } from 'node:fs';
import { summaryDriver } from './recovery-summary-driver';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { FakeAgent } from '@ovh/agents';
import { taskText } from '@ovh/core';
import { definition } from '@ovh/tools';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  AgentSubmission,
  LiveSocketEvents,
  LiveSocketFactory,
  RequestAnswer,
  DeliveryReceipt,
} from '@ovh/core/contracts';

const options = JSON.parse(process.argv[2]!) as {
  home: string;
  cwd: string;
  port: number;
  observeModels?: boolean;
};
const send = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
const event = (name: string, value: unknown) => send({ event: name, value });
let provider!: LiveSocketEvents;
const requests: Record<string, unknown>[] = [];
const providers: LiveSocketEvents[] = [];
const finishes: (() => void)[] = [];
let holdReady = false;
let completeAgent: () => void = () => {};
const sockets: LiveSocketFactory = {
  open(events) {
    provider = events;
    providers.push(events);
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const command = JSON.parse(raw) as Record<string, unknown>;
        requests.push(command);
        if (command.type === 'session.start') {
          event('provider:opening', {});
          if (!holdReady) events.message(JSON.stringify({ type: 'session.started' }));
        }
        if (command.type === 'response.create')
          queueMicrotask(() => {
            delegated({ type: 'response.created', response: { id: 'continued' } });
            delegated({ type: 'response.completed', response: { id: 'continued' } });
          });
        if (command.type === 'response.item.create') {
          const item = command.item as { call_id: string };
          event('result:' + item.call_id, command);
        }
        return true;
      },
      close() {},
    };
  },
};
class CheckpointAgent extends FakeAgent {
  private listener: (event: AgentEvent) => void = () => {};
  override subscribe(listener: (event: AgentEvent) => void) {
    this.listener = listener;
    return () => {
      this.listener = () => {};
    };
  }
  override submit(input: AgentSubmission) {
    const result = super.submit(input);
    completeAgent = () =>
      this.listener({
        type: 'completed',
        agentId: input.agentId,
        taskId: input.taskId,
        backendGen: 1,
        output: 'Durable completed agent result',
      });
    appendFileSync(join(options.cwd, 'agent-effects'), input.idempotencyKey + '\n');
    this.listener({
      type: 'request',
      agentId: input.agentId,
      taskId: input.taskId,
      backendGen: 1,
      request: {
        requestId: parseId('req', 'req_' + input.taskId.slice(5)),
        source: 'worker',
        correlationId: input.idempotencyKey,
        taskId: input.taskId,
        backendGen: 1,
        kind: 'input',
        question: 'Choose a branch',
        options: [],
        details: {},
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
    });
    event('agent:submitted', result);
    return result;
  }
  override answerRequest(answer: RequestAnswer): Promise<void> {
    appendFileSync(join(options.cwd, 'agent-answers'), JSON.stringify(answer) + '\n');
    event('agent:answered', answer);
    return new Promise(() => {});
  }
}
const runtime = start(options, {
  liveSockets: sockets,
  ...(options.observeModels && {
    dispatcherModel: {
      turn: () => {
        requests.push({ type: 'dispatcher.turn' });
        return Promise.reject(new Error('Unexpected dispatcher model request'));
      },
    },
  }),
  agents: {
    backends: new Map([
      [
        'checkpoint',
        ({ id }) => ({ backend: new CheckpointAgent(id), connect: () => Promise.resolve() }),
      ],
    ]),
  },
});
const sessionId = runtime.store.events(0)[0]!.sessionId;
runtime.store.subscribe((change) => {
  if (change.type !== 'record.changed') return;
  const record = change.data as { id: string; state: string };
  if (record.id.startsWith('task_')) event('task:changed', record);
  if (
    record.id.startsWith('task_') &&
    ['completed', 'failed', 'unknown', 'cancelled'].includes(record.state)
  )
    event('task:terminal', record);
});
function park(name: string, value: unknown): void {
  writeSync(1, JSON.stringify({ event: name, value }) + '\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error('Crash checkpoint unexpectedly resumed');
}
const summary = summaryDriver({ runtime, cwd: options.cwd, event, park });
runtime.tools.register(
  definition('counter', 'Durable test effect', { mode: { type: 'string' } }),
  (input) => {
    appendFileSync(join(options.cwd, 'effects'), JSON.stringify(input) + '\n');
    event('effect', input);
    return (input as { mode: string }).mode === 'pending'
      ? new Promise((resolve) => finishes.push(() => resolve('committed')))
      : Promise.resolve('committed');
  },
);
function delegated(value: object) {
  provider.message(
    JSON.stringify({ type: 'response.event', delegation_id: 'delegation', event: value }),
  );
}
async function command(op: string, args: Record<string, unknown>): Promise<unknown> {
  if (op.startsWith('summary-')) return summary.command(op, args);
  switch (op) {
    case 'hold-before-effect': {
      runtime.store.subscribe((change) => {
        const record = change.data as { id?: string; state?: string };
        if (
          change.type === 'record.changed' &&
          record.id?.startsWith('call_') &&
          record.state === 'requested'
        )
          park('call:prepared', { id: record.id });
      });
      return null;
    }
    case 'call': {
      const id = String(args.id);
      delegated({
        type: 'response.output_item.done',
        response_id: 'response_' + id,
        item: {
          type: 'function_call',
          call_id: id,
          name: args.name,
          arguments: JSON.stringify(args.input),
        },
      });
      delegated({ type: 'response.completed', response: { id: 'response_' + id } });
      return null;
    }
    case 'provider':
      providers[Number(args.connection ?? providers.length - 1)]!.message(JSON.stringify(args));
      return null;
    case 'provider-loss':
      // The provider ends the session. A closed sideband socket alone would only reattach.
      provider.message(JSON.stringify({ type: 'session.closed', reason: 'transport_closed' }));
      return null;
    case 'finish':
      finishes.shift()?.();
      return null;
    case 'hold-ready':
      holdReady = true;
      return null;
    case 'state':
      return {
        snapshot: runtime.store.snapshot(sessionId),
        records: runtime.store.records(sessionId),
        calls: runtime.store.calls(sessionId),
        events: runtime.store.events(0),
        requests,
        inputs: runtime.inputs.list(),
        conversation: summary.read(),
      };
    case 'resume':
      return runtime.tools.invoke('message_resume', {}).then(() => null);
    case 'take':
      return runtime.attention.take(String(args.priority) as 'pause') ?? null;
    case 'settle':
      runtime.attention.settle(String(args.id), args.receipt as DeliveryReceipt);
      return null;
    case 'submit':
      return runtime.agents.submit('worker', taskText('Run tests'), String(args.key));
    case 'cancel-task':
      return runtime.agents.cancel(parseId('task', String(args.id)));
    case 'complete-agent':
      completeAgent();
      return null;
    case 'answer':
      return runtime.tools.invoke(
        'answer',
        answerArgs(String(args.id), { text: String(args.text) }),
      );
    default:
      throw new Error('Unknown fixture command: ' + op);
  }
}
event('ready', { url: runtime.url });
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line) as { id: number; op: string; args: Record<string, unknown> };
  // Answers may stay pending at a crash checkpoint; keep reading other controls.
  void command(request.op, request.args).then(
    (result) => send({ id: request.id, result }),
    (error: unknown) => send({ id: request.id, error: String(error) }),
  );
}
summary.close();
runtime.close();
