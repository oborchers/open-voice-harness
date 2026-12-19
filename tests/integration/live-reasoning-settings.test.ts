import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AdapterSettingsValues, CallStatus, LiveSettings } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';

const id = 'gpt-live';
const config = `config_version=1
[profile]
prompt="Fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
transport="websocket"
[profile.live.adapters.gpt-live.options.responses.reasoning]
effort="none"
summary="concise"
`;

function fixture(profile = config) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-live-reasoning-settings-'));
  writeFileSync(join(home, 'config.toml'), profile);
  const peer = provider();
  const options = { cwd: home, home, port: 0 };
  let catalogRequests = 0;
  const ports = {
    liveSockets: peer.factory,
    liveModelGet: () => {
      catalogRequests++;
      return Promise.resolve({ data: [{ id: 'gpt-live-1.2' }, { id: 'gpt-live-1.1' }] });
    },
  };
  let runtime = startTestRuntime(options, ports);
  const request = (values?: AdapterSettingsValues, catalog = true) => {
    const url = new URL('/v1/settings/live', runtime.url);
    if (!catalog) url.searchParams.set('catalog', 'false');
    return fetch(url, {
      method: values ? 'PUT' : 'GET',
      headers: { Origin: url.origin },
      ...(values
        ? { body: JSON.stringify({ adapters: { [id]: { configVersion: 1, values } } }) }
        : {}),
    });
  };
  const read = async (values?: AdapterSettingsValues) =>
    (await (await request(values)).json()) as LiveSettings;
  const adapter = (settings: LiveSettings) =>
    settings.adapters.find(({ descriptor }) => descriptor.id === id)!;
  return {
    peer,
    catalogRequests: () => catalogRequests,
    request,
    read,
    adapter,
    currentCall: async (): Promise<CallStatus> =>
      (await (await fetch(new URL('/v1/call', runtime.url))).json()) as CallStatus,
    async setLanguage(language: string) {
      const url = new URL('/v1/settings/live?catalog=false', runtime.url);
      const response = await fetch(url, {
        method: 'PUT',
        headers: { Origin: url.origin },
        body: JSON.stringify({ scope: 'global', language }),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as LiveSettings;
    },
    connect: (cleanup: (() => void)[]) => client(runtime.url, cleanup),
    restart() {
      runtime.close();
      runtime = startTestRuntime(options, ports);
    },
    close() {
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test('a configured voice and reasoning change waits when it targets a different connection', async () => {
  const f = fixture();
  const cleanup = [() => f.close()];
  try {
    await f.connect(cleanup);
    const active = await f.currentCall();
    expect(active.call).toMatchObject({
      state: 'ready',
      voice: { adapter: id, model: 'gpt-live-1.2', transport: 'websocket' },
    });
    const next = await f.read({
      model: 'gpt-live-1',
      transport: 'webrtc',
      responsesModel: 'gpt-6.1-terra',
    });
    expect(next.call).toMatchObject({ status: 'next-call', model: 'gpt-6.1-terra' });
    expect(next.callReasoning).toEqual({ model: 'gpt-6-luna' });
    expect(next.callReasoningApplies).toBe('next-call');
    expect((await f.currentCall()).call).toMatchObject({
      id: active.call!.id,
      conversationId: active.call!.conversationId,
      voice: active.call!.voice,
    });
    expect(f.peer.requests.filter((item) => item['type'] === 'session.update')).toEqual([]);
    expect(f.peer.requests.filter((item) => item['type'] === 'session.start')).toHaveLength(1);
  } finally {
    for (const close of cleanup.reverse()) close();
  }
});

test('a custom Live model starts a call while its reasoning changes wait for the next call', async () => {
  const f = fixture(
    config.replace('transport="websocket"', 'transport="websocket"\nmodel="custom-live"'),
  );
  const cleanup = [() => f.close()];
  try {
    await f.connect(cleanup);
    expect(f.peer.requests.find(({ type }) => type === 'session.start')).toMatchObject({
      session: { model: 'custom-live' },
    });
    const saved = await f.read({ responsesModel: 'gpt-6.1-terra' });
    expect(saved.call).toMatchObject({ status: 'next-call', model: 'gpt-6.1-terra' });
    expect(saved.callReasoning).toEqual({ model: 'gpt-6-luna' });
    expect(f.peer.requests.filter(({ type }) => type === 'session.update')).toEqual([]);
  } finally {
    for (const close of cleanup.reverse()) close();
  }
});

test('picker reads and writes use the static catalog without querying provider accounts', async () => {
  const f = fixture();
  try {
    expect((await f.request(undefined, false)).status).toBe(200);
    expect((await f.request({ responsesEffort: 'high' }, false)).status).toBe(200);
    expect(f.catalogRequests()).toBe(0);
    expect(f.adapter(await f.read()).overrides).toEqual({ responsesEffort: 'high' });
    expect(f.catalogRequests()).toBeGreaterThan(0);
  } finally {
    f.close();
  }
});

test('the effective pair is validated and profile inheritance differs from provider default', async () => {
  const f = fixture();
  try {
    expect(f.adapter(await f.read()).defaults['responsesEffort']).toBe('none');
    const invalid = await f.request({ responsesModel: 'gpt-6.2-sol' });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain('Reasoning effort');
    expect(f.adapter(await f.read()).overrides).toEqual({});

    const saved = await f.read({
      responsesModel: 'gpt-6.2-sol',
      responsesEffort: 'provider-default',
    });
    expect(saved.call).toMatchObject({ status: 'next-call', model: 'gpt-6.2-sol' });
    expect(saved.call).not.toHaveProperty('reasoningEffort');
    f.restart();
    expect(f.adapter(await f.read()).values['responsesEffort']).toBe('provider-default');
    const reset = await f.read({});
    expect(f.adapter(reset).values['responsesEffort']).toBe('none');
    expect(f.adapter(reset).overrides).toEqual({});

    const custom = await f.read({ responsesModel: 'gpt-5.6-luna', responsesEffort: 'none' });
    expect(f.adapter(custom).values['responsesModel']).toBe('gpt-5.6-luna');
    const blocked = await f.request({ responsesModel: 'gpt-6.3-astra', responsesEffort: 'none' });
    expect(blocked.status).toBe(400);
  } finally {
    f.close();
  }
});

async function nextCommand(peer: ReturnType<typeof provider>, count: number) {
  for (let i = 0; i < 100; i++) {
    const updates = peer.requests.filter((item) => item['type'] === 'session.update');
    if (updates.length === count) return updates.at(-1)!;
    await Bun.sleep(5);
  }
  throw new Error(`Fixture did not receive update ${count}`);
}

test('a late backend rejection keeps the next reasoning change available on the current call', async () => {
  const f = fixture();
  const cleanup = [() => f.close()];
  try {
    await f.connect(cleanup);
    const original = (await f.currentCall()).call!;
    const first = f.read({ responsesModel: 'gpt-6.1-terra', responsesEffort: 'low' });
    const firstEvent = await nextCommand(f.peer, 1);
    f.peer.receive({ type: 'session.updated', client_event_id: firstEvent['event_id'] });
    expect((await first).call?.status).toBe('applied');
    f.peer.receive({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        code: 'responses_validation_failed',
        message: 'Fixture backend unavailable',
        client_event_id: firstEvent['event_id'],
      },
    });
    const rejected = await f.read();
    expect(rejected.call?.status).toBe('rejected');
    expect(rejected.call?.previousModel).toBeUndefined();
    expect(rejected.callReasoning).toBeUndefined();
    expect(rejected.callReasoningApplies).toBe('next-response');

    const resetEffort = { responsesModel: 'gpt-6.3-astra', responsesEffort: 'provider-default' };
    const staged = await f.read(resetEffort);
    expect(staged.call).toMatchObject({ model: 'gpt-6.3-astra', status: 'next-call' });
    expect(staged.callReasoning).toBeUndefined();
    expect(staged.callReasoningApplies).toBe('next-response');

    const next = f.read({ responsesModel: 'gpt-6.3-astra', responsesEffort: 'high' });
    const secondEvent = await nextCommand(f.peer, 2);
    f.peer.receive({ type: 'session.updated', client_event_id: secondEvent['event_id'] });
    const confirmed = await next;
    expect(confirmed.call?.status).toBe('applied');
    expect(confirmed.callReasoning?.model).toBe('gpt-6.3-astra');
    expect(confirmed.call?.reasoningEffort).toBe('high');
    const deferredEffort = await f.read(resetEffort);
    expect(deferredEffort.call).toMatchObject({ model: 'gpt-6.3-astra', status: 'next-call' });
    expect(deferredEffort.call?.reasoningEffort).toBeUndefined();
    expect(deferredEffort.callReasoning?.model).toBe('gpt-6.3-astra');
    expect(f.peer.requests.filter(({ type }) => type === 'session.update')).toHaveLength(2);
    expect((await f.currentCall()).call?.id).toBe(original.id);
    expect(f.peer.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1);
  } finally {
    for (const close of cleanup.reverse()) close();
  }
});

test('overlapping PUTs keep the latest saved pair and ignore stale provider results', async () => {
  const f = fixture();
  const cleanup = [() => f.close()];
  try {
    await f.connect(cleanup);
    const first = f.read({ responsesModel: 'gpt-6.1-terra', responsesEffort: 'low' });
    const firstEvent = await nextCommand(f.peer, 1);
    const firstPending = (await f.read()).call!;
    expect(firstPending).toMatchObject({ status: 'pending', model: 'gpt-6.1-terra' });

    const latest = f.read({ responsesModel: 'gpt-6.3-astra', responsesEffort: 'high' });
    const latestEvent = await nextCommand(f.peer, 2);
    const latestPending = (await f.read()).call!;
    expect(latestPending).toMatchObject({ status: 'pending', model: 'gpt-6.3-astra' });
    expect(latestPending.changeId).not.toBe(firstPending.changeId);
    const updatedLanguage = await f.setLanguage('de-DE');
    expect(updatedLanguage).toMatchObject({
      language: { value: 'de-DE', origin: 'global-settings' },
      call: latestPending,
    });
    expect(f.peer.requests.filter((item) => item['type'] === 'session.update')).toHaveLength(2);
    f.peer.receive({ type: 'session.updated', client_event_id: firstEvent['event_id'] });
    expect((await f.read()).call).toEqual(latestPending);

    f.peer.receive({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'Fixture rejection',
        client_event_id: latestEvent['event_id'],
      },
    });
    const result = await latest;
    expect(result.call).toMatchObject({
      changeId: latestPending.changeId,
      status: 'rejected',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'high',
      previousModel: 'gpt-6.1-terra',
      message: 'Fixture rejection',
    });
    expect(result.callReasoning).toMatchObject({ model: 'gpt-6.1-terra' });
    expect(f.adapter(result).overrides).toEqual({
      responsesModel: 'gpt-6.3-astra',
      responsesEffort: 'high',
    });
    await first;
    expect((await f.read()).call).toEqual(result.call);
    expect(f.peer.requests.filter((item) => item['type'] === 'session.start')).toHaveLength(1);
  } finally {
    for (const close of cleanup.reverse()) close();
  }
});
