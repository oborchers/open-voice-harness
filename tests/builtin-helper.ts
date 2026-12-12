import { BuiltinAgent } from '@ovh/agents';
import {
  conversationId,
  EffectGate,
  externalEnvelope,
  taskToolResults,
  profileText,
  taskText,
} from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  BuiltinLimits,
  JsonValue,
  ModelProvider,
  TaskEffectGate,
  ToolBoundary,
} from '@ovh/core/contracts';
import { Tools, definition, registerTaskResult } from '@ovh/tools';
import { harness } from './unit/helpers';

export const completed = { text: 'Done', toolCalls: [], finish: 'stop' } as const;
export const effectStep = {
  text: '',
  toolCalls: [{ name: 'effect', input: {} }],
  finish: 'tools',
} as const;
export async function turns(count = 12) {
  for (let i = 0; i < count; i++) await Promise.resolve();
}
export function builtinHarness(
  options: {
    model?: ModelProvider;
    before?: ToolBoundary['before'];
    effectClass?: 'read' | 'write';
    effect?: () => Promise<JsonValue>;
    limits?: BuiltinLimits;
  } = {},
) {
  const { store, ids } = harness();
  const sessionId = store.create('/test').id;
  const agentId = parseId('agt', ids.next('agt'));
  const taskId = parseId('task', ids.next('task'));
  const proof = {
    effects: 0,
    reportedEffects: 0,
    journaledBefore: 0,
    authorizedBefore: 0,
    deniedAttempts: 0,
    deniedEffects: 0,
  };
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(store, sessionId, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    event(type) {
      if (type === 'tool.succeeded') proof.reportedEffects++;
    },
    before: async (...args) => {
      const decision = await (options.before?.(...args) ??
        Promise.resolve({ allowed: true, reason: '' }));
      if (decision.allowed) proof.authorizedBefore++;
      else proof.deniedAttempts++;
      return decision;
    },
  };
  const registry = new Tools(boundary);
  registry.register(
    { ...definition('effect', 'A gated effect', {}), effect: options.effectClass ?? 'unknown' },
    () => {
      proof.effects++;
      if (store.calls(sessionId).at(-1)?.state === 'running') proof.journaledBefore++;
      return options.effect?.() ?? Promise.resolve('effect-result');
    },
  );
  registerTaskResult(registry, (id) => taskToolResults(store, sessionId, id));
  const effectsGate = new EffectGate({
    store,
    sessionId,
    identity: ids,
    executor: registry,
    boundary,
  });
  const timers = new Map<number, { ms: number; work: () => void }>();
  let timerId = 0;
  let elapsed = 0;
  const scheduler = {
    after(ms: number, work: () => void) {
      const id = ++timerId;
      timers.set(id, { ms: elapsed + ms, work });
      return () => {
        timers.delete(id);
      };
    },
  };
  const submission = {
    agentId,
    taskId,
    sessionId,
    conversationId: conversationId(sessionId),
    prompt: taskText('Perform work'),
    idempotencyKey: 'once',
  };
  let modelCalls = 0;
  const backend = new BuiltinAgent({
    agentId,
    envelope: (text) =>
      boundary.envelope({
        id: boundary.next(),
        source: 'builtin:context',
        kind: 'tool_result',
        time: boundary.now(),
        text,
      }),
    instructions: profileText('Trusted profile'),
    tools: () => registry.modelDefinitions(true),
    effects: Object.assign<TaskEffectGate, { invoke(): never }>(
      {
        run: (call, signal, allowedTools) =>
          effectsGate.run(
            {
              ...call,
              scope: 'builtin',
              providerCallId: `task:${call.taskId}:${call.step}:${call.index}`,
              providerGen: 0,
            },
            () => !signal.aborted,
            { signal, allowedTools },
          ),
        cancel: (id) => effectsGate.cancel(id),
      },
      {
        invoke() {
          throw new Error('Builtin bypassed EffectGate.run');
        },
      },
    ),
    model: options.model ?? {
      turn: () =>
        Promise.resolve(
          ++modelCalls === 1
            ? { ...effectStep, toolCalls: [...effectStep.toolCalls] }
            : { ...completed, toolCalls: [] },
        ),
    },
    scheduler,
    ...(options.limits ? { limits: options.limits } : {}),
  });
  return {
    backend,
    submission,
    store,
    sessionId,
    registry,
    gate: effectsGate,
    proof,
    timers,
    modelCalls: () => modelCalls,
    fire(ms: number) {
      elapsed += ms;
      for (const [id, timer] of [...timers])
        if (timer.ms <= elapsed && timers.delete(id)) timer.work();
    },
    close() {
      backend.close();
      effectsGate.close();
      store.close();
    },
  };
}
