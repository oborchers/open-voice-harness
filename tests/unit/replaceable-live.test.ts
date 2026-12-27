import { resolvedLive } from '../live/configured-adapter';
import { RelayLive } from '../fixtures/relay-live';
import { harness } from './helpers';
import { expect, test } from 'bun:test';
import { geminiFixture, google } from './gemini-fixture';
import { replaceableLive } from '../../packages/server/src/bootstrap/replaceable-live';
import { mcpVoiceTools } from '../../packages/server/src/bootstrap/mcp-voice-tools';
import { effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
import type { ToolOfferObserver } from '../../packages/server/src/bootstrap/tool-offer-record';
const fakeConfig = () =>
  effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
import type { LiveAdapter, LiveEvent, LiveTool } from '@ovh/core/contracts';

test('provider replacement retains subscriptions and forwards optional and required ports', async () => {
  const first = new RelayLive();
  const second: LiveAdapter = new RelayLive();
  second.negotiate = (offer) => Promise.resolve(offer + '-answer');
  second.power = () => true;
  second.steer = () => true;
  const activity: boolean[] = [];
  second.activity = (speaking) => activity.push(speaking);
  let count = 0;
  const profile = fakeConfig().values.profile;
  const resolved = resolvedLive(profile);
  const owned = replaceableLive(() => ({
    adapter: count++ ? second : first,
    adapterId: 'fixture',
    resolved,
    profile,
  }));
  const live = owned.adapter;
  const seen: LiveEvent[] = [];
  const unsubscribe = live.subscribe((event) => seen.push(event));
  const input = { providerGen: 1, history: [], instructions: profileText('fixture'), tools: [] };
  live.connect(input);
  expect(seen).toHaveLength(1);
  expect(live.capabilities).toEqual(first.capabilities);
  expect(live.immediateWork).toBe(false);
  expect('power' in live).toBe(false);
  expect('steer' in live).toBe(false);
  const { store } = harness();
  const session = store.create('/fixture');
  const envelope = externalEnvelope(store, session.id, {
    id: 'fixture',
    source: 'test',
    kind: 'result',
    text: 'result',
    time: '2026-12-10T12:00:00.000Z',
  });
  live.submitToolResult('call', envelope, 1);
  store.close();
  live.inject(profileText('fixture'), 'silent');
  live.cancelResponse();
  live.activity?.(true);
  owned.refresh();
  expect(owned.current()).toBe(second);
  live.activity?.(true);
  live.activity?.(false);
  expect(activity).toEqual([true, false]);
  expect(await live.negotiate?.('offer')).toBe('offer-answer');
  expect(live.power?.('standby')).toBe(true);
  expect(live.steer?.(profileText('listen'))).toBe(true);
  live.connect(input);
  expect(seen).toHaveLength(2);
  unsubscribe();
  live.connect(input);
  expect(seen).toHaveLength(2);
  live.close();
});

test('replacing the provider keeps the evidence of held results, and nothing else', () => {
  const dropped: LiveEvent = {
    type: 'toolResultDelivery',
    providerGen: 1,
    callId: 'call',
    resultId: 'result',
    outcome: 'dropped',
  };
  const first = new RelayLive();
  const subscribe = first.subscribe.bind(first);
  const listeners: ((event: LiveEvent) => void)[] = [];
  first.subscribe = (listener) => {
    listeners.push(listener);
    const unsubscribe = subscribe(listener);
    return () => {
      listeners.splice(listeners.indexOf(listener), 1);
      unsubscribe();
    };
  };
  const close = (event: LiveEvent) => listeners.forEach((listener) => listener(event));
  first.close = () => {
    close({ type: 'closed', providerGen: 1, reason: 'close_requested' });
    close(dropped);
  };
  const profile = fakeConfig().values.profile;
  let count = 0;
  const owned = replaceableLive(() => ({
    adapter: count++ ? new RelayLive() : first,
    adapterId: 'fixture',
    resolved: resolvedLive(profile),
    profile,
  }));
  const seen: LiveEvent[] = [];
  owned.adapter.subscribe((event) => seen.push(event));
  owned.refresh();
  expect(seen).toEqual([dropped]);
  expect(listeners).toEqual([]);
});

test.each([['new'], []])(
  'retries an unconfirmed replacement from an explicit reload (%j)',
  async (...names) => {
    const adapter: LiveAdapter = new RelayLive();
    const requests: string[][] = [];
    let reject!: () => void;
    adapter.updateTools = (tools, rejected) => {
      reject = rejected;
      requests.push(tools.map(({ name }) => name));
      return requests.length === 1 ? 'sent' : 'current-call';
    };
    const profile = fakeConfig().values.profile;
    const opened: number[] = [];
    const changes: Parameters<ToolOfferObserver['changed']>[] = [];
    const owner = replaceableLive(
      () => ({ adapter, adapterId: 'fixture', resolved: resolvedLive(profile), profile }),
      {
        opened: ({ providerGen }) => opened.push(providerGen),
        changed: (...change) => changes.push(change),
      },
    );
    const tool = (name: string): LiveTool => ({ name, description: name, parameters: {} });
    // The tools of OVH come first, those of connected servers in configured order.
    const current = [
      tool('mcp_call'),
      ...names.map((name) => tool(`a__${name}`)),
      tool('b__other'),
    ];
    owner.adapter.connect({
      providerGen: 1,
      history: [],
      instructions: profileText('fixture'),
      tools: [tool('mcp_call'), tool('a__old'), tool('b__other')],
    });
    const { update: reload, status } = mcpVoiceTools(
      owner,
      () => true,
      () => current,
      (name) => name.split('__')[0],
    );
    const catalog = {
      status: 'ready' as const,
      tools: names.map((name) => ({ name, qualifiedName: `a__${name}` })),
      added: names,
      removed: ['old'],
      updated: [],
    };
    expect(await reload(catalog)).toMatchObject({
      directUpdate: 'sent',
      tools: names.map(() => ({ direct: 'sent', generic: 'current-call' })),
    });
    const same = { ...catalog, added: [], removed: [] };
    expect(await reload(same)).toMatchObject({
      directUpdate: 'current-call',
      tools: names.map(() => ({ direct: 'current-call' })),
    });
    expect(await reload(same)).toMatchObject({ directUpdate: 'unchanged' });
    expect(status(same.tools, false)).toEqual(
      same.tools.map((tool) => ({ ...tool, direct: 'unavailable', generic: 'unavailable' })),
    );
    expect(requests).toEqual([current.map(({ name }) => name), current.map(({ name }) => name)]);
    reject();
    expect(changes.map(([, , status]) => status)).toEqual(['sent', 'current-call', 'rejected']);
    expect(await reload(same)).toMatchObject({ directUpdate: 'current-call' });
    expect(requests).toHaveLength(3);
    expect(opened).toEqual([1]);
    owner.adapter.close();
  },
);

test('a notice withdrawn before the pause is not spoken through the wrapper', async () => {
  const s = geminiFixture();
  const profile = fakeConfig().values.profile;
  const owned = replaceableLive(() => ({
    adapter: s.live,
    adapterId: 'gemini-live',
    resolved: resolvedLive(profile),
    profile,
  }));
  await s.listen();
  let current = true;
  owned.adapter.inject(profileText('Withdrawn notice.'), 'spoken', () => current);
  current = false;
  s.receive(google.status('idle'));
  s.time.advance(0);
  expect(s.commands()).toEqual([]);
  s.live.close();
});
