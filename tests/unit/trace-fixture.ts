import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  conversationId,
  conversationUpdates,
  EffectGate,
  externalEnvelope,
  MessageDelivery,
  Messages,
  PendingInputs,
  StateAttention,
  Store,
} from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  ConversationUpdatesInput,
  ExternalEnvelope,
  JsonValue,
  LiveEvent,
  ProfileText,
  Task,
  ToolBoundary,
  TypedMessage,
} from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { definition, Tools } from '@ovh/tools';
import { RemoteMcpTasks } from '../../packages/server/src/bootstrap/remote-mcp-tasks';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import {
  recordLiveEvent,
  recordToolDelivery,
} from '../../packages/server/src/ingress/relay-output';
import { VoiceTaskResults } from '../../packages/server/src/ingress/voice-task-results';
import { openDatabase } from '../../packages/server/src/platform/database';
import { digest } from './helpers';
import { virtualTime } from './time';

type McpResult = Record<string, JsonValue>;

/** How the fixture's one tool behaves for a call. */
export type Behavior = 'later' | 'answer' | 'lost' | 'refused' | 'denied' | 'approval';

const target = { server: 'notes', endpoint: 'notes-endpoint', account: 'a', tool: 'ask' };

/**
 * A working folder with an on-disk database, filled by the runtime's own gate, remote task
 * poller, messages and delivery. Only the MCP server and the voice provider are made up.
 */
export function traceWorld(provider: 'gpt-live' | 'gemini-live' = 'gpt-live') {
  const root = mkdtempSync(join(tmpdir(), 'ovh-trace-'));
  const home = join(root, 'home');
  mkdirSync(join(home, 'state'), { recursive: true });
  const path = join(home, 'state/runtime.sqlite');
  const time = virtualTime();
  let next = 0;
  const ids = { next: (prefix: string) => `${prefix}_${String(++next).padStart(26, '0')}` };
  const finished = new Map<string, JsonValue>();
  const cancelled = new Set<string>();
  const behaviors = new Map<string, Behavior>();
  let store!: Store;
  let runtime!: ReturnType<typeof process>;
  const sessionId = (() => {
    store = new Store(openDatabase(path), time.clock, ids, { digest });
    return store.resume(root).id;
  })();

  function process() {
    const attention = new StateAttention(() => ({ count: 1, summary: '' }));
    const inputs = new PendingInputs({ store, sessionId, attention, ...time });
    const messages = new Messages({ store, ids, sessionId, attention, inputs, ...time });
    const delivery = new MessageDelivery(messages);
    attention.bindDelivery(delivery);
    const live = new FakeLive();
    const injected: string[] = [];
    live.inject = (envelope: ExternalEnvelope | ProfileText) => {
      if (typeof envelope !== 'string') injected.push(envelope.id);
      return true;
    };
    const tasks = new RemoteMcpTasks({
      store,
      sessionId,
      ...time,
      client: () => ({
        taskAccount: () => target.account,
        taskEndpoint: () => target.endpoint,
        getTask: (taskId: string) => {
          if (cancelled.has(taskId)) {
            const times = { createdAt: time.clock.now(), lastUpdatedAt: time.clock.now() };
            const task = { resultType: 'complete' as const, taskId, ttlMs: null, ...times };
            return Promise.resolve({
              status: 'ok' as const,
              task: { ...task, status: 'cancelled' as const },
            });
          }
          const result = finished.get(taskId);
          const base = { resultType: 'complete' as const, taskId, ttlMs: null };
          const at = { createdAt: time.clock.now(), lastUpdatedAt: time.clock.now() };
          return Promise.resolve({
            status: 'ok' as const,
            task:
              result === undefined
                ? { ...base, ...at, status: 'working' as const }
                : { ...base, ...at, status: 'completed' as const, result: result as McpResult },
          });
        },
        repeatTask: () => Promise.resolve({ status: 'unavailable' as const }),
        cancelTask: (taskId: string) => {
          cancelled.add(taskId);
          return Promise.resolve('ok' as const);
        },
        redact: (value: unknown) => structuredClone(value) as JsonValue,
      }),
    });
    const observe = (callId: string, reason: string, delivered: string) =>
      store.recordEvent(sessionId, 'mcp.observation', {
        callId,
        server: 'notes',
        phase: 'call',
        reason,
        delivery: delivered,
      });
    const boundary: ToolBoundary = {
      envelope: (input) => externalEnvelope(store, sessionId, input),
      now: time.clock.now,
      next: () => ids.next('call'),
      event: (type, data) => store.recordEvent(sessionId, type, data),
      before: (callId) =>
        Promise.resolve(
          behaviors.get(callId) === 'denied'
            ? { allowed: false, reason: 'CANARY reason' }
            : { allowed: true, reason: '' },
        ),
    };
    const registry = new Tools(boundary);
    let decide: (denial?: string) => void = () => {};
    const gate = new EffectGate({
      store,
      sessionId,
      identity: ids,
      executor: registry,
      boundary,
      approval: {
        required: (name) => behavior === 'approval' && name === 'notes__ask',
        ask: () =>
          new Promise<string | undefined>((resolve) => {
            decide = resolve;
          }),
      },
    });
    let behavior: Behavior = 'answer';
    registry.register(
      definition('notes__ask', 'Ask', { text: { type: 'string' } }),
      (_input, _signal, context): Promise<McpResult> => {
        const callId = context!.invocationId!;
        observe(callId, 'dispatch_started', 'unknown');
        if (behavior === 'refused') {
          observe(callId, 'session_expired', 'not_sent');
          return Promise.resolve({ status: 'failed', reason: 'CANARY refused' });
        }
        if (behavior === 'lost') {
          observe(callId, 'timeout', 'unknown');
          return Promise.resolve({ status: 'unknown', reason: 'CANARY lost' });
        }
        observe(callId, 'response_received', 'responded');
        if (behavior === 'later') {
          tasks.prepare(callId, target, { text: 'CANARY input' });
          const receipt = { taskId: `remote-${callId}`, createdAt: time.clock.now() };
          tasks.accept(callId, target, { ...receipt, ttlMs: null, pollIntervalMs: 1000 });
          return Promise.resolve({ status: 'accepted', callId });
        }
        return Promise.resolve({ text: 'CANARY answer' });
      },
    );
    registry.register(definition('agent_submit', 'Submit', {}), () => {
      const taskId = parseId('task', ids.next('task'));
      world.task(taskId, 'starting');
      return Promise.resolve({ state: 'accepted', taskId });
    });
    registry.register(definition('status', 'Read', { id: { type: 'string' } }), () =>
      Promise.resolve({ text: 'CANARY status' }),
    );
    const views = { view: { type: 'string' }, id: { type: 'string' } };
    registry.register(
      {
        name: 'conversation_updates',
        description: 'Read',
        parameters: {
          type: 'object',
          properties: views,
          required: ['view'],
          additionalProperties: false,
        },
      },
      (input, _signal, context) =>
        Promise.resolve(
          conversationUpdates(messages, inputs)(
            input as unknown as ConversationUpdatesInput,
            context?.fetched,
          ),
        ),
    );
    tasks.start(messages, (data) => ({
      kind: 'image' as const,
      reference: data,
      mediaType: 'image/png',
    }));
    const results = new VoiceTaskResults({ store, sessionId, live });
    const playback = new AttentionPlayback({ attention, live });
    return {
      attention,
      messages,
      delivery,
      inputs,
      tasks,
      gate,
      results,
      playback,
      injected,
      use(next: Behavior) {
        behavior = next;
      },
      decide: (denial?: string) => decide(denial),
      close() {
        results.close();
        tasks.close();
        delivery.close();
        messages.close();
        inputs.close();
        gate.close();
      },
    };
  }
  runtime = process();

  let provided = 0;
  const providerGen = () => store.session(sessionId).providerGen;
  const world = {
    root,
    home,
    path,
    time,
    sessionId,
    get store() {
      return store;
    },
    get runtime() {
      return runtime;
    },
    async tick(ms = 1000) {
      time.advance(ms);
      for (let i = 0; i < 4; i++) await Promise.resolve();
    },
    /** Start a voice call. Its provider connection is recorded as the server records it. */
    async call(token = 'call') {
      store.voice.claim(sessionId, { token, callId: token, newStart: true }, digest);
      store.recordEvent(sessionId, 'provider.opened', { adapter: provider, model: provider });
      await world.tick(10);
      runtime.results.start();
    },
    hangUp() {
      store.voice.endCall(sessionId);
      runtime.results.close();
    },
    restart() {
      runtime.close();
      store.close();
      store = new Store(openDatabase(path), time.clock, ids, { digest });
      runtime = process();
    },
    /** A tool call of the model, through the gate that the runtime uses. */
    async request(
      behavior: Behavior = 'answer',
      name = 'notes__ask',
      input: JsonValue = { text: 'CANARY input' },
      toolRoundId?: string,
    ) {
      runtime.use(behavior);
      let id = '';
      const stop = store.subscribe((event) => {
        const data = event.data as { id: string };
        if (event.type !== 'record.changed' || id || !data.id.startsWith('call_')) return;
        id = data.id;
        behaviors.set(id, behavior);
      });
      const result = runtime.gate.run({
        scope: 'live:provider',
        providerCallId: `provider-${++provided}`,
        providerGen: providerGen(),
        name,
        input,
        ...(toolRoundId ? { toolRoundId } : {}),
      });
      if (behavior !== 'approval') await result;
      else await world.tick(10);
      stop();
      return { id, result };
    },
    /** What a live adapter records about a tool result, under its own call ID. */
    deliver(
      call: string,
      outcome: 'sent' | 'held' | 'offered' | 'dropped' = 'sent',
      resultId = call,
    ) {
      recordToolDelivery(store, sessionId, {
        type: 'toolResultDelivery',
        providerGen: providerGen(),
        callId: `provider-${call}`,
        resultId,
        outcome,
      });
    },
    /** The server finishes a remote task, and the poller learns it. */
    async complete(call: string, text = 'CANARY result') {
      finished.set(`remote-${call}`, { content: [{ type: 'text', text }] });
      // An unchanged task is asked at most five minutes apart.
      await world.tick(5 * 60_000);
    },
    /** The model acknowledges every context it got so far. */
    acknowledge(ids_: readonly string[] = runtime.injected) {
      for (const id of ids_) {
        const event: LiveEvent =
          provider === 'gemini-live'
            ? { type: 'injectSent', providerGen: providerGen(), ids: [id], mode: 'spoken' }
            : { type: 'injectAck', providerGen: providerGen(), id, mode: 'silent' };
        recordLiveEvent(store, sessionId, event);
        runtime.playback.event(event);
      }
      runtime.injected.length = 0;
    },
    announce() {
      return runtime.playback.inject('pause');
    },
    messageOf(call: string) {
      return runtime.messages.list().find((view) => view.details.originId === call)!.message.id;
    },
    id: <K extends 'task' | 'call'>(prefix: K) => parseId(prefix, ids.next(prefix)),
    /** An agent task as the agent domain stores it. */
    task(taskId: string, state: Task['state'], data: Record<string, JsonValue> = {}) {
      const id = parseId('task', taskId);
      const at = time.clock.now();
      store.putRecord({
        id,
        sessionId,
        conversationId: conversationId(sessionId),
        state,
        data: {
          agent: 'worker',
          title: 'CANARY title',
          createdAt: at,
          updatedAt: at,
          output: 'CANARY output',
          noticePending: false,
          ...(state === 'completed' || state === 'failed' ? { finishedAt: at } : {}),
          ...data,
        },
      });
    },
    /** A typed message and the tool call that its text model made. */
    async typed(state: TypedMessage['state']) {
      const id = parseId('txt', ids.next('txt'));
      const message = {
        id,
        conversationId: conversationId(sessionId),
        input: { text: 'CANARY typed' },
        state,
      } as TypedMessage;
      store.typed.put(sessionId, message);
      store.recordEvent(sessionId, 'conversation.message', message);
      await runtime.gate.run({
        scope: 'typed',
        providerCallId: `typed-${++provided}`,
        providerGen: providerGen(),
        name: 'notes__ask',
        input: { text: 'CANARY input' },
        typedMessageId: id,
      });
      const calls = store.records(sessionId).filter((record) => record.id.startsWith('call_'));
      return { id, call: calls.at(-1)!.id };
    },
    close() {
      runtime.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return world;
}
