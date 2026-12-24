import { afterEach, expect, test } from 'bun:test';
import type { LiveSettings, LiveSettingsInput, SecretSlotList } from '@ovh/core/contracts';
import { conversationId } from '@ovh/core';
import { readUsage } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';
import { cleanup, put, workspace } from './mcp-helpers';
import { conversationSummary } from '../../packages/server/src/bootstrap/summary';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const native = `
[profile]
prompt="Summary enablement fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
transport="websocket"
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="env:SHARED"
[profile.dispatcher]
adapter="openai"
model="gpt-6-luna"
api_key="env:SHARED"
`;

function fixture(profile = native, available = true) {
  const options = workspace(profile);
  const voice = provider();
  const titles: Record<string, unknown>[] = [];
  const summaries: Record<string, unknown>[] = [];
  const writes: string[] = [];
  let catalogs = 0;
  const ports: NonNullable<Parameters<typeof startTestRuntime>[1]> = {
    liveSockets: voice.factory,
    secrets: {
      registry: new Map([
        [
          'env',
          {
            get: (name) =>
              Promise.resolve(available && name === 'SHARED' ? 'synthetic-shared' : undefined),
            set: (name) => {
              writes.push(name);
              return Promise.resolve();
            },
          },
        ],
      ]),
    },
    liveModelGet: () => {
      catalogs++;
      return Promise.resolve({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-live-1.1' }] });
    },
    textModelHttp: (_url, init) => {
      if (typeof init?.body !== 'string') throw Error('Expected JSON request');
      const body = JSON.parse(init.body) as Record<string, unknown>;
      titles.push(body);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-shared');
      return Promise.resolve(
        Response.json({
          id: 'title-fixture',
          created_at: 1,
          status: 'completed',
          model: body['model'],
          output: [
            {
              type: 'message',
              role: 'assistant',
              id: 'title-message',
              content: [{ type: 'output_text', text: 'Printer comparison', annotations: [] }],
            },
          ],
          usage: { input_tokens: 40, output_tokens: 5, total_tokens: 45 },
        }),
      );
    },
    summaryTransport: {
      send: (body) => {
        const request = JSON.parse(body) as Record<string, unknown>;
        summaries.push(request);
        return Promise.resolve({
          status: 'completed',
          model: request['model'],
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: '{"conversation":"Compared printers","important":"Choose tomorrow"}',
                },
              ],
            },
          ],
          usage: { input_tokens: 40, output_tokens: 10 },
        });
      },
    },
  };
  let app = startTestRuntime(options, ports);
  cleanup.push(() => app.close());
  const settings = async (input?: LiveSettingsInput) =>
    fetch(new URL('/v1/settings/live?catalog=false', app.url), {
      method: input ? 'PUT' : 'GET',
      headers: { Origin: new URL(app.url).origin, 'Content-Type': 'application/json' },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
  return {
    get app() {
      return app;
    },
    voice,
    folder: options.cwd,
    options,
    titles,
    summaries,
    writes,
    get catalogs() {
      return catalogs;
    },
    settings,
    async read(input?: LiveSettingsInput) {
      const result = await settings(input);
      expect(result.status).toBe(200);
      return (await result.json()) as LiveSettings;
    },
    restart() {
      app.close();
      app = startTestRuntime(options, ports);
    },
  };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 1400; i++) {
    if (check()) return;
    await Bun.sleep(5);
  }
  expect(check()).toBe(true);
}

test('inspection leaves summaries off and model titles reuse shared credentials independently', async () => {
  const f = fixture();
  const initial = await f.read();
  expect(initial.modelRoles).toMatchObject({
    summaries: 'off',
    summaryEnablement: { enabled: false, inherited: false, overridden: false, available: true },
    summary: { model: 'gpt-6-luna' },
    titles: { selected: 'off', available: ['text', 'summary'] },
  });
  expect(f.app.config.values.profile.summary).toMatchObject({
    enabled: false,
    credentialSource: 'dispatcher',
  });
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  expect(f.voice.requests).toHaveLength(0);
  expect(f.catalogs).toBe(0);
  const changed = await f.read({ modelRoles: { titles: 'summary' } });
  expect(changed.modelRoles?.summaries).toBe('off');
  const disabled = await f.read({ modelRoles: { summaries: false } });
  expect(disabled.modelRoles?.summaryEnablement?.credentialSource).toBe('dispatcher');
  expect(disabled.modelRoles?.titles.selected).toBe('summary');
  const response = await fetch(new URL('/v1/settings/secrets', f.app.url));
  const keys = (await response.json()) as SecretSlotList;
  const shared = keys.providers!.find((p) => p.reference === 'summary.api_key')!;
  expect(shared.shared).toContain('dispatcher.api_key');
  expect(shared.shared).toContain('live.gpt-live.api_key');
  expect(shared.use).toContain('conversation titles');
  f.restart();
  expect((await f.read()).modelRoles?.summaryEnablement?.enabled).toBe(false);
  const call = await client(f.app.url, cleanup);
  f.voice.receive({ type: 'session.input_transcript.delta', delta: 'Compare printer prices' });
  f.voice.receive({ type: 'session.output_transcript.delta', delta: 'Compare their ink costs.' });
  call.ws.send(JSON.stringify({ type: 'finish' }));
  await call.closed;
  await until(() => f.titles.length === 1);
  expect(f.titles[0]).toMatchObject({ model: 'gpt-6-luna', max_output_tokens: 128 });
  const session = f.app.store.conversations.selected(f.folder)!;
  await until(
    () =>
      f.app.store.conversations.get(f.folder, conversationId(session)).title ===
      'Printer comparison',
  );
  const evidence = readUsage(f.options, {
    from: new Date(Date.now() - 60_000).toISOString(),
    until: new Date(Date.now() + 60_000).toISOString(),
    offset: 0,
  }).evidence.find((item) => item.source === 'title');
  expect(evidence).toMatchObject({
    model: 'gpt-6-luna',
    estimated: true,
  });
  expect(evidence?.usd).toBeCloseTo((40 * 0.1 + 5 * 0.5) / 1_000_000, 12);
  expect(f.summaries).toHaveLength(0);
  expect(f.writes).toEqual([]);
});

test('explicit summary opt-in sends its selected strict JSON model and persisted opt-out survives restart', async () => {
  const f = fixture();
  const enabled = await f.read({
    modelRoles: { summaries: true, summary: { model: 'gpt-6-luna', reasoningEffort: 'high' } },
  });
  expect(enabled.modelRoles?.summaryEnablement).toMatchObject({
    enabled: true,
    inherited: false,
    overridden: true,
  });
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  f.restart();
  expect((await f.read()).modelRoles?.summaryEnablement?.enabled).toBe(true);
  await client(f.app.url, cleanup);
  f.voice.receive({ type: 'session.input_transcript.delta', delta: 'Compare printer prices' });
  await until(() => f.summaries.length === 1);
  expect(f.summaries[0]).toMatchObject({
    model: 'gpt-6-luna',
    reasoning: { effort: 'high' },
    text: { format: { type: 'json_schema', strict: true } },
  });
  expect(f.app.config.values.profile.summary?.model).toBe('gpt-6-luna');
  await f.read({ modelRoles: { summaries: false } });
  f.restart();
  const off = await f.read();
  expect(off.modelRoles).toMatchObject({
    summaries: 'off',
    summary: { model: 'gpt-6-luna' },
    summaryEnablement: { enabled: false, overridden: true },
  });
  expect(f.summaries).toHaveLength(1);
  expect(f.titles).toHaveLength(0);
  expect(f.writes).toEqual([]);
}, 10000);

test('missing credentials are separate from model availability and never activate paid work', async () => {
  const f = fixture(native, false);
  const settings = await f.read();
  expect(settings.modelRoles?.summaryEnablement).toMatchObject({
    enabled: false,
    available: false,
  });
  expect(settings.modelRoles?.summaryEnablement?.problem).toContain('API key');
  expect(settings.modelRoles?.summary?.choices.some((c) => c.model === 'gpt-6-luna')).toBe(true);
  expect(settings.modelRoles?.titles.available).not.toContain('summary');
  expect(settings.modelRoles?.titles.available).not.toContain('text');
  expect((await f.settings({ modelRoles: { titles: 'text' } })).status).toBe(400);
  expect((await f.settings({ modelRoles: { titles: 'summary' } })).status).toBe(400);
  expect((await f.settings({ modelRoles: { summaries: true } })).status).toBe(400);
  expect(f.summaries).toHaveLength(0);
  expect(f.titles).toHaveLength(0);
  expect(f.voice.requests).toHaveLength(0);
});

test('shared references offer one source and changing a source with opt-in uses the proposed available voice binding', async () => {
  const shared = fixture();
  const initial = await shared.read();
  expect(initial.modelRoles?.summaryEnablement?.credentialChoices).toEqual([
    {
      source: 'dispatcher',
      label: 'Shared OpenAI connection (text + voice)',
      available: true,
      sharedWith: ['voice'],
    },
  ]);
  const mixed = fixture(
    native.replace(
      'model="gpt-6-luna"\napi_key="env:SHARED"',
      'model="gpt-6-luna"\napi_key="env:ABSENT"',
    ),
  );
  const before = await mixed.read();
  expect(before.modelRoles?.summaryEnablement).toMatchObject({
    available: false,
    credentialSource: 'dispatcher',
  });
  expect(before.modelRoles?.summaryEnablement?.credentialChoices).toEqual([
    { source: 'dispatcher', label: 'Existing OpenAI text connection', available: false },
    { source: 'voice', label: 'Existing OpenAI GPT-Live voice connection', available: true },
  ]);
  expect(before.modelRoles?.titles.available).not.toContain('summary');
  const switched = await mixed.read({
    modelRoles: { summary: { credentialSource: 'voice' }, summaries: true, titles: 'summary' },
  });
  expect(switched.modelRoles?.summaryEnablement).toMatchObject({
    available: true,
    enabled: true,
    credentialSource: 'voice',
  });
  mixed.restart();
  expect((await mixed.read()).modelRoles?.summaryEnablement).toMatchObject({
    available: true,
    enabled: true,
    credentialSource: 'voice',
  });
  expect(mixed.app.config.values.profile.summary?.credentialSource).toBe('voice');
  expect(mixed.summaries).toHaveLength(0);
  expect(mixed.titles).toHaveLength(0);
  expect(mixed.writes).toEqual([]);
});

test('a missing separate summary key never falls back until its source is explicitly changed', async () => {
  const f = fixture(
    native +
      '\n[profile.summary]\nadapter="responses"\napi_key="env:ABSENT"\nmodel="gpt-6-luna"\ninstructions="Keep the separate summary instructions"\n',
  );
  const initial = await f.read();
  expect(initial.modelRoles?.summaryEnablement).toMatchObject({
    available: false,
    credentialSource: 'summary',
    enabled: true,
  });
  expect(initial.modelRoles?.titles.available).toContain('text');
  expect(initial.modelRoles?.titles.available).not.toContain('summary');
  expect((await f.settings({ modelRoles: { titles: 'summary' } })).status).toBe(400);
  const alternate = await f.read({
    modelRoles: { summary: { credentialSource: 'voice' }, titles: 'summary', summaries: false },
  });
  expect(alternate.modelRoles?.summaryEnablement).toMatchObject({
    credentialSource: 'voice',
    available: true,
    enabled: false,
  });
  expect(f.app.config.values.profile.summary).toMatchObject({
    api_key: 'env:ABSENT',
    instructions: 'Keep the separate summary instructions',
    model: 'gpt-6-luna',
    credentialSource: 'voice',
  });
  f.restart();
  expect((await f.read()).modelRoles?.summaryEnablement?.credentialSource).toBe('voice');
  await f.read({ modelRoles: { summary: { credentialSource: 'summary' }, titles: 'off' } });
  expect(f.app.config.values.profile.summary?.credentialSource).toBe('summary');
  expect((await f.read()).modelRoles?.summaryEnablement?.available).toBe(false);
  expect(f.summaries).toHaveLength(0);
  expect(f.titles).toHaveLength(0);
  expect(f.writes).toEqual([]);
});

test('an exact native dispatcher model with configured rates is available for actual JSON summaries', async () => {
  const f = fixture(
    native.replace(
      'model="gpt-6-luna"\napi_key="env:SHARED"',
      'model="gpt-6.1-terra"\napi_key="env:SHARED"\ncontext_window_tokens=4096\ninput_cost_per_token=0.000002\noutput_cost_per_token=0.000008',
    ),
  );
  expect(
    (await f.read()).modelRoles?.summary?.choices.some(
      (choice) => choice.model === 'gpt-6.1-terra' && choice.titleEligible,
    ),
  ).toBe(true);
  await f.read({
    modelRoles: {
      summary: { model: 'gpt-6.1-terra' },
      dispatcher: { model: 'gpt-6.2-sol' },
      summaries: true,
    },
  });
  expect(f.app.config.values.profile.summary).toMatchObject({
    model: 'gpt-6.1-terra',
    contextWindowTokens: 4096,
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 8,
  });
  f.restart();
  await client(f.app.url, cleanup);
  f.voice.receive({ type: 'session.input_transcript.delta', delta: 'Compare printer prices' });
  await until(() => f.summaries.length === 1);
  expect(f.summaries[0]).toMatchObject({
    model: 'gpt-6.1-terra',
    text: { format: { type: 'json_schema', strict: true } },
  });
}, 10000);

for (const source of ['dispatcher', 'summary'] as const)
  test(`removed explicit ${source} source stays unavailable after restart without paid fallback`, async () => {
    const separate =
      source === 'summary'
        ? '\n[profile.summary]\nadapter="responses"\napi_key="env:SHARED"\n'
        : '';
    const f = fixture(native + separate);
    await f.read({
      modelRoles: { summary: { credentialSource: source }, summaries: true, titles: 'summary' },
    });
    const changedProfile =
      source === 'summary' ? native : native.slice(0, native.indexOf('[profile.dispatcher]'));
    put(`${f.options.home}/config.toml`, `config_version=1\n${changedProfile}`);
    f.restart();
    const after = await f.read();
    expect(after.modelRoles?.summaryEnablement).toMatchObject({
      credentialSource: source,
      available: false,
      enabled: true,
    });
    expect(after.modelRoles?.titles.available).not.toContain('summary');
    expect(f.app.config.values.profile.summary?.credentialSource).toBe(source);
    const session = f.app.store.conversations.selected(f.folder)!;
    expect(
      conversationSummary(
        f.app.store,
        session,
        f.app.config.values.profile,
        {
          send() {
            throw Error('Must not dispatch an unavailable summary');
          },
        },
        () => () => Promise.reject(Error('Must not open any replacement credential')),
      ),
    ).toBeUndefined();
    await client(f.app.url, cleanup);
    f.voice.receive({ type: 'session.input_transcript.delta', delta: 'Compare printer prices' });
    f.voice.receive({ type: 'session.output_transcript.delta', delta: 'Compare their ink costs.' });
    await Bun.sleep(30);
    expect(f.titles).toHaveLength(0);
    expect(f.summaries).toHaveLength(0);
    expect(f.writes).toEqual([]);
    expect((await f.read()).modelRoles?.summaryEnablement).toMatchObject({
      credentialSource: source,
      available: false,
    });
    f.restart();
    expect((await f.read()).modelRoles?.summaryEnablement).toMatchObject({
      credentialSource: source,
      available: false,
    });
  });

for (const optIn of [{ summaries: true }, { titles: 'summary' }] as const)
  test(`implicit ${'summaries' in optIn ? 'summary' : 'title'} opt-in pins its source before a later source removal`, async () => {
    const f = fixture();
    expect((await f.read()).modelRoles?.summaryEnablement?.credentialChoices).toHaveLength(1);
    await f.read({ modelRoles: optIn });
    expect(f.app.config.values.profile.summary?.credentialSource).toBe('dispatcher');
    f.restart();
    const saved = await f.read();
    expect(saved.modelRoles?.summary?.overrides.credentialSource).toBe('dispatcher');
    put(
      `${f.options.home}/config.toml`,
      `config_version=1\n${native.slice(0, native.indexOf('[profile.dispatcher]'))}`,
    );
    f.restart();
    const after = await f.read();
    expect(after.modelRoles?.summaryEnablement).toMatchObject({
      credentialSource: 'dispatcher',
      available: false,
    });
    expect(after.modelRoles?.summary?.overrides.credentialSource).toBe('dispatcher');
    await client(f.app.url, cleanup);
    f.voice.receive({ type: 'session.input_transcript.delta', delta: 'Compare printer prices' });
    f.voice.receive({ type: 'session.output_transcript.delta', delta: 'Compare their ink costs.' });
    await Bun.sleep(30);
    expect(f.titles).toHaveLength(0);
    expect(f.summaries).toHaveLength(0);
    expect(f.writes).toEqual([]);
  });

test('lost model prices retain the exact chosen model and voice source across restarts without inference', async () => {
  const priced = native.replace(
    'model="gpt-6-luna"\napi_key="env:SHARED"',
    'model="gpt-6.1-terra"\napi_key="env:SHARED"\ncontext_window_tokens=4096\ninput_cost_per_token=0.000002\noutput_cost_per_token=0.000008',
  );
  const f = fixture(priced);
  await f.read({
    modelRoles: {
      summary: { model: 'gpt-6.1-terra', credentialSource: 'voice' },
      summaries: true,
      titles: 'summary',
    },
  });
  f.restart();
  expect((await f.read()).modelRoles?.summaryEnablement).toMatchObject({
    available: true,
    credentialSource: 'voice',
  });
  put(`${f.options.home}/config.toml`, `config_version=1\n${native}`);
  f.restart();
  for (let restart = 0; restart < 2; restart++) {
    const settings = await f.read();
    expect(settings.modelRoles).toMatchObject({
      summaries: 'off',
      summary: { model: 'gpt-6.1-terra' },
      summaryEnablement: { enabled: true, available: false, credentialSource: 'voice' },
    });
    expect(settings.modelRoles?.summaryEnablement?.problem).toContain('context and token prices');
    expect(
      settings.modelRoles?.summary?.choices.some(
        (choice) => choice.model === 'gpt-6.1-terra' && !choice.titleEligible,
      ),
    ).toBe(true);
    expect(
      settings.modelRoles?.summaryEnablement?.credentialChoices?.find(
        (choice) => choice.source === 'voice',
      )?.available,
    ).toBe(true);
    expect(settings.modelRoles?.titles.available).not.toContain('summary');
    const session = f.app.store.conversations.selected(f.folder)!;
    expect(
      conversationSummary(
        f.app.store,
        session,
        f.app.config.values.profile,
        {
          send() {
            throw Error('Must not dispatch an unpriced summary');
          },
        },
        () => () => Promise.reject(Error('Must not open a replacement credential')),
      ),
    ).toBeUndefined();
    if (restart === 0) f.restart();
  }
  await client(f.app.url, cleanup);
  f.voice.receive({ type: 'session.input_transcript.delta', delta: 'Compare printer prices' });
  f.voice.receive({ type: 'session.output_transcript.delta', delta: 'Compare their ink costs.' });
  await Bun.sleep(30);
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  expect(f.writes).toEqual([]);
});

test('a configured compatible voice credential keeps its actual provider label when another voice adapter is selected', async () => {
  const f = fixture(
    native
      .replace('adapter="gpt-live"', 'adapter="gemini-live"')
      .replace(
        'model="gpt-6-luna"\napi_key="env:SHARED"',
        'model="gpt-6-luna"\napi_key="env:ABSENT"',
      ),
  );
  const settings = await f.read();
  expect(settings.selected).toBe('gemini-live');
  expect(
    settings.modelRoles?.summaryEnablement?.credentialChoices?.find(
      (choice) => choice.source === 'voice',
    ),
  ).toMatchObject({ available: true, label: 'Existing OpenAI GPT-Live voice connection' });
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  expect(f.voice.requests).toHaveLength(0);
});

test('mixed native key availability offers only the title connection with a usable key', async () => {
  const f = fixture(
    native.replace(
      'model="gpt-6-luna"\napi_key="env:SHARED"',
      'model="gpt-6-luna"\napi_key="env:ABSENT"',
    ),
  );
  const before = await f.read();
  expect(before.modelRoles?.titles.available).not.toContain('text');
  expect((await f.settings({ modelRoles: { titles: 'text' } })).status).toBe(400);
  const switched = await f.read({
    modelRoles: { summary: { credentialSource: 'voice' }, titles: 'summary', summaries: false },
  });
  expect(switched.modelRoles?.titles.available).toEqual(['summary']);
  expect((await f.settings({ modelRoles: { titles: 'text' } })).status).toBe(400);
  expect((await f.read()).modelRoles?.titles.selected).toBe('summary');
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  expect(f.voice.requests).toHaveLength(0);
  expect(f.catalogs).toBe(0);
});

test('an unavailable separate summary key leaves native text model titles usable', async () => {
  const f = fixture(native + '\n[profile.summary]\nadapter="responses"\napi_key="env:ABSENT"\n');
  const before = await f.read();
  expect(before.modelRoles?.titles.available).toContain('text');
  expect(before.modelRoles?.titles.available).not.toContain('summary');
  const selected = await f.read({ modelRoles: { titles: 'text' } });
  expect(selected.modelRoles?.titles.selected).toBe('text');
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  expect(f.voice.requests).toHaveLength(0);
  expect(f.catalogs).toBe(0);
});

test('inactive summary aliases and title-only use have distinct key impact before and after restart', async () => {
  const f = fixture(native.slice(0, native.indexOf('[profile.dispatcher]')));
  const keys = async () => {
    const response = await fetch(new URL('/v1/settings/secrets', f.app.url));
    expect(response.status).toBe(200);
    const providers = ((await response.json()) as SecretSlotList).providers!;
    const voice = providers.find((provider) => provider.reference === 'live.gpt-live.api_key')!;
    const summary = providers.find((provider) => provider.reference === 'summary.api_key');
    return { shared: voice.shared, snapshot: voice.writeTarget, summary: summary?.use };
  };
  const off = await keys();
  await f.read({ modelRoles: { titles: 'summary' } });
  const titleOnly = await keys();
  await f.read({ modelRoles: { summaries: true } });
  const both = await keys();
  await f.read({ modelRoles: { summaries: false } });
  f.restart();
  const restored = await keys();
  await f.read({ modelRoles: { titles: 'off' } });
  const disabled = await keys();
  expect(titleOnly.shared).toContain('summary.api_key');
  expect(restored).toEqual(titleOnly);
  expect(both.summary).toContain('conversation titles');
  expect(off.shared).not.toContain('summary.api_key');
  expect(off.snapshot).not.toBe(titleOnly.snapshot);
  expect(disabled.shared).not.toContain('summary.api_key');
  expect(disabled.snapshot).toBe(off.snapshot);
  expect(f.titles).toHaveLength(0);
  expect(f.summaries).toHaveLength(0);
  expect(f.writes).toEqual([]);
  expect(f.catalogs).toBe(0);
});
