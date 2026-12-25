import { expect, test } from 'bun:test';
import type { AgentModelPreference } from '@ovh/core/contracts';
import {
  agentModelControl,
  type AgentChoiceSource,
} from '../../packages/server/src/bootstrap/agent-model-settings';
import { agentModelRoute } from '../../packages/server/src/ingress/agent-model-routes';
import type { ApiOptions } from '../../packages/server/src/ingress/api-auth';
import type { RequestIdentity } from '../../packages/server/src/ingress/credentials';

const saved: Record<string, AgentModelPreference> = {};
const store = {
  preference: (agent: string) => saved[agent] ?? {},
  choice: () => undefined,
  save(agent: string, preference: AgentModelPreference) {
    saved[agent] = preference;
  },
};
const listed = { models: [], efforts: [] };

test('reads run one after another and report what cannot be read', async () => {
  const order: string[] = [];
  const source = (name: string, fails = false): AgentChoiceSource => ({
    kind: 'choice',
    async options() {
      order.push(`${name} starts`);
      await Bun.sleep(5);
      order.push(`${name} ends`);
      if (fails) throw new Error('No sign-in');
      return listed;
    },
  });
  const agents = new Map<string, AgentChoiceSource>([
    ['one', source('one', true)],
    ['two', source('two')],
    ['silent', { kind: 'choice' }],
    ['helper', { kind: 'fixed', fixedModel: 'fixed', quirk: 'own-mode' }],
  ]);
  const control = agentModelControl(store, () => agents);
  const here = new AbortController().signal;
  const gone = AbortSignal.abort();
  const results = await Promise.all([
    control.options({ agent: 'one' }, here),
    control.options({ agent: 'two' }, here),
    control.options({ agent: 'two' }, gone),
    control.options({ agent: 'silent' }, here),
  ]);
  expect(results.map(({ status }) => status)).toEqual(['failed', 'listed', 'failed', 'failed']);
  expect(order).toEqual(['one starts', 'one ends', 'two starts', 'two ends']);
  expect(() => control.options({ agent: 'helper' }, here)).toThrow('no choice');
  expect(control.list().agents.at(-1)).toEqual({
    name: 'helper',
    kind: 'fixed',
    fixedModel: 'fixed',
    quirk: 'own-mode',
    preference: {},
  });
  expect(agentModelControl(store, () => undefined).list()).toEqual({ agents: [] });
});

const url = 'http://ovh.test/v1/settings/agent-models';
const options = (more: Partial<ApiOptions>) =>
  ({
    origins: new Set(['http://ovh.test']),
    config: { values: { auth: { mode: 'none' } } },
    ...more,
  }) as unknown as ApiOptions;
const put = () =>
  new Request(url, {
    method: 'PUT',
    headers: { Origin: 'http://ovh.test' },
    body: '{"agent":"one","preference":{}}',
  });
const identity = { kind: 'local' } as RequestIdentity;

test('the route answers only its own paths, and a fault is not reported as a refusal', async () => {
  const failing = {
    list: () => ({ agents: [] }),
    set() {
      throw new Error('Disk full');
    },
    options: () => Promise.reject(new Error('unused')),
  };
  const other = new Request('http://ovh.test/v1/session');
  expect(await agentModelRoute(other, options({}), identity)).toBeUndefined();
  const missing = agentModelRoute(new Request(url), options({}), identity);
  expect(await missing.catch((error: Error) => error.message)).toBe('Agent settings unavailable');
  const fault = agentModelRoute(put(), options({ agentModels: failing }), identity);
  expect(await fault.catch((error: Error) => error.message)).toBe('Disk full');
});
