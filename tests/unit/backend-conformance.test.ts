import { parallelBackendConformance } from '../conformance/parallel';
import { poolPeer } from './acp-pool-helper';
import { parseId } from '@ovh/core/contracts';
import { ExternalAgent } from '@ovh/agents';
import { expect, test } from 'bun:test';
import { backendConformance } from '../conformance/backend';
import { assertGuaranteeClaim } from '../conformance/guarantees';
import { scriptedAgent, launch, submission, agentId, timers, flush } from './agent-helper';

for (const agentInfo of [
  { name: 'codex-acp', version: '2.14.0' },
  { name: 'claude-agent-acp', version: '0.117.1' },
])
  backendConformance(agentInfo.name, () => {
    const peer = scriptedAgent({ init: { protocolVersion: 1, agentInfo } });
    return {
      backend: peer.backend,
      submission,
      connect: () => peer.backend.startAgent(launch),
      submissions: () =>
        peer.channels
          .flatMap((channel) => channel.sent)
          .filter((message) => message['method'] === 'session/prompt').length,
      loseAfterEffect: async () => {
        peer.channels.at(-1)!.events.lost();
        await flush();
      },
      restore: async () => {
        const next = scriptedAgent({ init: { protocolVersion: 1, agentInfo } });
        await next.backend.startAgent(launch);
        return next.backend;
      },
    };
  });
backendConformance('External MCP', () => {
  let effects = 0;
  const create = () =>
    new ExternalAgent({
      agentId,
      scheduler: timers().scheduler,
      operations: { submit: 'submit', status: 'status', cancel: 'cancel' },
      call: {
        invoke: (name) => {
          if (name === 'submit') effects++;
          return Promise.resolve({ state: name === 'submit' ? 'accepted' : 'unknown' });
        },
      },
    });
  const backend = create();
  return {
    backend,
    submission,
    connect: () => backend.attach(agentId, 'test-reference'),
    submissions: () => effects,
    loseAfterEffect: () => {
      backend.close();
      return Promise.resolve();
    },
    restore: async () => {
      const next = create();
      await next.attach(agentId, 'test-reference');
      return next;
    },
  };
});
test('guarantee conformance rejects claims stronger than observed behavior', () => {
  const reported = {
    effects: 1,
    reportedEffects: 1,
    journaledBefore: 0,
    authorizedBefore: 0,
    deniedAttempts: 0,
    deniedEffects: 0,
  };
  expect(() => assertGuaranteeClaim('observed')).toThrow('observed effect evidence');
  expect(() => assertGuaranteeClaim('observed', { ...reported, reportedEffects: 0 })).toThrow();
  assertGuaranteeClaim('observed', reported);
  expect(() => assertGuaranteeClaim('gated', reported)).toThrow('enforced gate evidence');
  assertGuaranteeClaim('gated', {
    ...reported,
    journaledBefore: 1,
    authorizedBefore: 1,
    deniedAttempts: 1,
  });
  expect(() =>
    assertGuaranteeClaim('gated', {
      ...reported,
      journaledBefore: 1,
      authorizedBefore: 1,
      deniedAttempts: 1,
      deniedEffects: 1,
    }),
  ).toThrow();
});

test('operations template detects duplicate steer, cancel and answer effects', async () => {
  const { assertMutationRetries } = await import('../conformance/operations');
  for (const deduplicate of [true, false]) {
    const effects = { steer: 0, cancel: 0, answer: 0 };
    const keys = new Set<string>();
    const record = (operation: keyof typeof effects, key: string) => {
      const scoped = `${operation}:${key}`;
      if (!deduplicate || !keys.has(scoped)) effects[operation]++;
      keys.add(scoped);
    };
    const result = assertMutationRetries({
      operations: {
        steer: (input) => {
          record('steer', input.idempotencyKey);
          return Promise.resolve();
        },
        cancel: (input) => {
          record('cancel', input.idempotencyKey);
          return Promise.resolve('requested');
        },
        answer: (input) => {
          record('answer', input.idempotencyKey);
          return Promise.resolve();
        },
        reconcile: (input) =>
          Promise.resolve({
            taskId: input.taskId,
            state: 'unknown',
            output: '',
            effectOutcome: 'unknown',
          }),
      },
      steer: { taskId: submission.taskId, prompt: submission.prompt, idempotencyKey: 'same' },
      cancel: { taskId: submission.taskId, idempotencyKey: 'same' },
      answer: {
        answer: { requestId: parseId('req', 'req_' + '1'.repeat(26)), outcome: 'declined' },
        idempotencyKey: 'same',
      },
      effects: () => effects,
    });
    if (deduplicate) await result;
    else expect(result).rejects.toThrow('Repeated operation key');
  }
});

for (const info of [
  { name: 'codex-acp', version: '2.14.0' },
  { name: 'claude-agent-acp', version: '0.117.1' },
]) {
  parallelBackendConformance(`${info.name} pool`, () => {
    const peer = poolPeer({ info });
    return {
      backend: peer.backend,
      input: peer.input,
      connect: peer.connect,
      settle: peer.settle,
      output: peer.update,
      finish: peer.finish,
      lose: (index) => peer.channels[index]!.events.lost(),
      submissions: () =>
        peer.channels
          .flatMap((channel) => channel.sent)
          .filter((call) => call['method'] === 'session/prompt').length,
    };
  });
}
