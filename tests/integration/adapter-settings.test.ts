import { conversationId } from '@ovh/core';
import type { LiveTool } from '@ovh/core/contracts';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { FakeLive, liveAdapterDefinitions } from '@ovh/live';
import type {
  LiveConnect,
  LiveSettings,
  LiveSettingsInput,
  RegisteredLiveAdapter,
} from '@ovh/core/contracts';
import { client, geminiPeer } from './live-tool-helper';

const root = () => mkdtempSync(join(tmpdir(), 'ovh-adapter-settings-'));
const profile = `config_version=1
[profile]
prompt="Adapter settings fixture"
[profile.tools]
search_backend="openai-hosted"
[profile.tools.search]
provider="searxng"
base_url="http://127.0.0.1:1"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
delegation="client"
clientReadOnly=true
typedInput="text-model"
[profile.live.adapters.gpt-responses]
responsesModel="test"
typedInput="text-model"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`;
const settings = async (url: string, value?: LiveSettingsInput) =>
  fetch(new URL('/v1/settings/live', url), {
    ...(value ? { method: 'PUT', body: JSON.stringify(value) } : {}),
    headers: { Origin: new URL(url).origin },
  });

test('server setup requires a dispatcher when the selected adapter uses client delegation', () => {
  const home = root();
  try {
    writeFileSync(
      join(home, 'config.toml'),
      profile.split('[profile.live.adapters.gpt-responses]')[0]!,
    );
    expect(() => start({ home, cwd: home, port: 0 })).toThrow('requires profile.dispatcher');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a Gemini profile of an earlier version is refused with every line to delete', () => {
  const home = root();
  try {
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
prompt="Earlier Gemini profile"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-4-live"
transport="websocket"
interruptionSource="provider"
`,
    );
    expect(() => start({ home, cwd: home, port: 0 })).toThrow(
      'Delete from [profile.live.adapters.gemini-live]: model = "gemini-4-live", ' +
        'transport = "websocket", interruptionSource = "provider". ' +
        'This adapter always uses WebRTC.',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('one runtime binds the new tool mode and catalog only after ending the current call', async () => {
  const home = root();
  writeFileSync(join(home, 'config.toml'), profile);
  let observeTools: (tools: LiveTool[]) => void = () => {};
  const started: Record<string, unknown>[] = [];
  const google = geminiPeer();
  const sockets = {
    http: ((request) => {
      if (!request.url.endsWith(':webrtc')) started.push({ setup: request.body });
      return google.factory.http(request);
    }) satisfies typeof google.factory.http,
    open(events: Parameters<typeof google.factory.open>[0]) {
      queueMicrotask(() => events.open());
      return {
        send(data: string) {
          const event = JSON.parse(data) as Record<string, unknown>;
          if (event['type'] === 'session.start') {
            started.push(event);
            queueMicrotask(() => events.message('{"type":"session.started","session":{}}'));
          }
          if (event['event_type'] === 'interaction.connect')
            queueMicrotask(() => events.message('{"event_type":"interaction.connected"}'));
          if (event['event_type'] === 'interaction.cancel')
            queueMicrotask(() => events.message('{"event_type":"interaction.cancelled"}'));
          return true;
        },
        close() {},
      };
    },
  };
  const gpt = liveAdapterDefinitions().find(({ descriptor }) => descriptor.id === 'gpt-live')!;
  const responses: RegisteredLiveAdapter = {
    ...gpt,
    descriptor: { ...gpt.descriptor, id: 'gpt-responses' },
  };
  const runtime = start(
    { home, cwd: home, port: 0 },
    {
      liveDefinitions: [responses],
      textModel: {
        turn(input) {
          observeTools(input.tools);
          return Promise.resolve({ text: 'Fixture answer', toolCalls: [], finish: 'stop' });
        },
      },

      liveModelGet: () => Promise.reject(new Error('Offline fixture')),
      liveSockets: sockets,
    },
  );
  const clean: (() => void)[] = [];
  const cases = [
    { adapter: 'gpt-live', next: 'gpt-responses', delegation: 'client', readOnly: true },
    { adapter: 'gpt-responses', next: 'gemini-live', delegation: 'responses', readOnly: false },
    { adapter: 'gemini-live', next: 'gpt-live' },
    { adapter: 'gpt-live', delegation: 'client', readOnly: true },
  ];
  try {
    for (const [index, entry] of cases.entries()) {
      const connection = await client(runtime.url, clean);
      const event = started[index]!;
      if (entry.delegation) {
        const session = event['session'] as {
          delegation: { type: string; responses?: { tools: { type: string; name?: string }[] } };
        };
        expect(session.delegation.type).toBe(entry.delegation);
        if (entry.readOnly) expect(session.delegation.responses).toBeUndefined();
        else {
          const tools = session.delegation.responses!.tools;
          expect(tools).toContainEqual({ type: 'web_search' });
          expect(tools.some(({ name }) => name === 'write')).toBe(true);
        }
      } else {
        const setup = event['setup'] as { tools: { type: string; name: string }[] };
        const declarations = setup.tools;
        expect(declarations.some(({ name }) => name === 'write')).toBe(true);
        expect(declarations.some(({ name }) => name === 'web_search')).toBe(true);
        expect(declarations.every(({ type }) => type === 'function')).toBe(true);
      }
      if (entry.delegation) {
        const tools = new Promise<LiveTool[]>((resolve) => {
          observeTools = resolve;
        });
        const id = conversationId(runtime.store.events(0)[0]!.sessionId);
        const accepted = await fetch(new URL(`/v1/conversations/${id}/messages`, runtime.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `switch-${index}` },
          body: JSON.stringify({ text: 'Read the configured tool list.' }),
        });
        expect(accepted.status).toBe(200);
        expect((await tools).some(({ name }) => name === 'write')).toBe(!entry.readOnly);
      }
      const active = runtime.live;
      if (entry.next)
        expect((await settings(runtime.url, { adapter: entry.next })).status).toBe(200);
      expect(runtime.live).toBe(active);
      expect(started).toHaveLength(index + 1);
      connection.ws.send(JSON.stringify({ type: 'finish' }));
      await connection.closed;
    }
    const opened = runtime.store.events(0).filter((event) => event.type === 'provider.opened');
    expect(opened.map(({ providerGen }) => providerGen)).toEqual([1, 2, 3, 4]);
    expect(opened.map(({ data }) => data)).toMatchObject([
      { adapter: 'gpt-live', usageUnit: 'seconds', usdPerMinute: 0.05, priceVersion: '2026-12-19' },
      {
        adapter: 'gpt-responses',
        usageUnit: 'seconds',
        usdPerMinute: 0.05,
        priceVersion: '2026-12-19',
      },
      {
        adapter: 'gemini-live',
        usageUnit: 'tokens',
        usdPerMinute: null,
        priceVersion: '2026-12-24',
      },
      { adapter: 'gpt-live', usageUnit: 'seconds', usdPerMinute: 0.05, priceVersion: '2026-12-19' },
    ]);
  } finally {
    clean.forEach((close) => close());
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('an extension registers its own fields, saves settings and connects through its definition', async () => {
  const home = root();
  writeFileSync(join(home, 'config.toml'), 'config_version=1\n');
  const input: { label?: string; connection?: LiveConnect } = {};
  const fake = liveAdapterDefinitions()[0]!;
  const echo: RegisteredLiveAdapter = {
    descriptor: {
      ...fake.descriptor,
      id: 'echo',
      label: 'Echo extension',
      configVersion: 3,
      settings: [
        {
          key: 'echoLabel',
          label: 'Echo label',
          kind: 'string',
          writable: 'browser',
          default: 'initial',
          visibleWhen: { key: 'profileMode', value: 'public' },
        },
        {
          key: 'profileMode',
          label: 'Internal mode',
          kind: 'string',
          writable: 'profile',
          default: 'public',
        },
        {
          key: 'hidden',
          label: 'Hidden field',
          kind: 'string',
          writable: 'browser',
          default: 'sample',
          visibleWhen: { key: 'profileMode', value: 'private' },
        },
      ],
    },
    select(raw) {
      const selection = fake.select(raw);
      return {
        ...selection,
        create() {
          input.label = String(raw.settings?.echoLabel);
          return new (class extends FakeLive {
            override connect(connection: LiveConnect) {
              input.connection = connection;
              super.connect(connection);
            }
          })();
        },
      };
    },
  };
  const runtime = start({ home, cwd: home, port: 0 }, { liveDefinitions: [echo] });
  const clean: (() => void)[] = [];
  try {
    const initial = (await (await settings(runtime.url)).json()) as LiveSettings;
    expect(initial.adapters.find(({ descriptor }) => descriptor.id === 'echo')).toMatchObject({
      descriptor: { label: 'Echo extension', configVersion: 3 },
      values: { echoLabel: 'initial' },
    });
    const echoFields = initial.adapters.find(({ descriptor }) => descriptor.id === 'echo')!
      .descriptor.settings;
    expect(echoFields.map(({ key }) => key)).toEqual(['echoLabel']);
    expect(echoFields[0]!.visibleWhen).toBeUndefined();
    const write = await settings(runtime.url, {
      adapter: 'echo',
      adapters: { echo: { configVersion: 3, values: { echoLabel: 'saved' } } },
    });
    expect(write.status).toBe(200);
    expect(((await write.json()) as LiveSettings).selected).toBe('echo');
    const call = await client(runtime.url, clean);
    expect(input).toMatchObject({ label: 'saved', connection: { providerGen: 1 } });
    const first = input.connection;
    const active = runtime.live;
    expect((await settings(runtime.url, { adapter: 'fake' })).status).toBe(200);
    expect(runtime.live).toBe(active);
    expect(input.connection).toBe(first);
    call.ws.send(JSON.stringify({ type: 'finish' }));
    await call.closed;
    const offline = await client(runtime.url, clean);
    expect(input.connection).toBe(first);
    expect((await settings(runtime.url, { adapter: 'echo' })).status).toBe(200);
    offline.ws.send(JSON.stringify({ type: 'finish' }));
    await offline.closed;
    const reopened = await client(runtime.url, clean);
    expect(input.connection).not.toBe(first);
    expect(input.label).toBe('saved');
    reopened.ws.send(JSON.stringify({ type: 'finish' }));
    await reopened.closed;
  } finally {
    clean.forEach((close) => close());
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('provider model catalogs use their own slots, cache requests and report unavailable catalogs', async () => {
  const home = root();
  const gpt = `[profile.live.adapters.gpt-live.secrets]
api_key="env:OVH_GPT_CATALOG_FIXTURE"
[profile.live.adapters.gemini-live.secrets]
api_key="env:OVH_GEMINI_CATALOG_FIXTURE"
`;
  writeFileSync(join(home, 'config.toml'), profile + gpt);
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const calls: string[] = [];
  const definition = liveAdapterDefinitions().find(
    ({ descriptor }) => descriptor.id === 'gpt-live',
  )!;
  const fallback: RegisteredLiveAdapter = {
    ...definition,
    descriptor: { ...definition.descriptor, id: 'gpt-responses' },
  };
  const runtime = start(
    { home, cwd: home, port: 0 },
    {
      liveDefinitions: [fallback],
      secrets: {
        registry: new Map([
          [
            'env',
            {
              get: (name: string) => Promise.resolve(name),
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
      async liveModelGet(url, authorization) {
        const parsed = new URL(url);
        const name = await authorization.secret();
        calls.push(name);
        if (parsed.hostname === 'api.openai.com' && name === 'OVH_GPT_CATALOG_FIXTURE')
          return {
            data: [
              { id: 'gpt-live-1' },
              { id: 'gpt-live-1.1' },
              { id: 'gpt-realtime-2' },
              { id: 'gpt-live-transcribe' },
            ],
          };
        if (parsed.hostname === 'generativelanguage.googleapis.com')
          return parsed.searchParams.has('pageToken')
            ? {
                models: [
                  {
                    name: 'models/gemini-future-live',
                    supportedGenerationMethods: ['bidiGenerateContent'],
                  },
                ],
              }
            : {
                models: [
                  { name: 'models/gemini-text', supportedGenerationMethods: ['generateContent'] },
                ],
                nextPageToken: 'next',
              };
        throw new Error('Provider failed');
      },
    },
  );
  const options = (value: LiveSettings, id: string) =>
    value.adapters
      .find(({ descriptor }) => descriptor.id === id)
      ?.descriptor.settings.find((field) => field.key === 'model')
      ?.options?.map(({ value }) => value);
  try {
    const snapshots = await Promise.all([settings(runtime.url), settings(runtime.url)]);
    const result = (await snapshots[0].json()) as LiveSettings;
    expect(options(result, 'gpt-live')).toEqual(['gpt-live-1', 'gpt-live-1.1']);
    const gptBlock = result.adapters.find(({ descriptor }) => descriptor.id === 'gpt-live')!;
    expect(gptBlock.values.model).toBe('gpt-live-1.2');
    expect(gptBlock.issues).toContain(
      'Your account does not list GPT-Live 1.2. Select GPT-Live 1.1 in Settings > Models.',
    );
    expect(options(result, 'gemini-live')).toEqual(['gemini-future-live']);
    expect(calls.filter((name) => name === 'OVH_GPT_CATALOG_FIXTURE')).toHaveLength(1);
    expect(calls.filter((name) => name === 'OVH_GEMINI_CATALOG_FIXTURE')).toHaveLength(2);
    expect(options(result, 'gpt-responses')).toEqual([
      'gpt-live-1.2',
      'gpt-live-1.1',
      'gpt-live-1',
    ]);
    expect(
      result.adapters.find(({ descriptor }) => descriptor.id === 'gpt-responses')!.catalog,
    ).toBe('unavailable');
    expect(
      result.adapters.find(({ descriptor }) => descriptor.id === 'gpt-responses')!.issues,
    ).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('OVH_GPT_CATALOG_FIXTURE');
    expect(
      (
        await settings(runtime.url, {
          adapter: 'gemini-live',
          adapters: {
            'gemini-live': { configVersion: 1, values: { model: 'gemini-future-live' } },
          },
        })
      ).status,
    ).toBe(200);
    expect(calls).toHaveLength(4);
  } finally {
    runtime.close();
    warning.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

test('model list HTTP uses authorization, rejects error responses and obeys cancellation', async () => {
  const { liveCatalogGet } = await import('../../packages/server/src/platform/provider');
  const classifier = liveAdapterDefinitions().find(
    ({ descriptor }) => descriptor.id === 'gemini-live',
  )?.setup?.invalidKey;
  expect(classifier).toBeDefined();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      expect(request.headers.get('authorization')).toBe('Bearer catalog-fixture');
      if (request.url.endsWith('/invalid'))
        return Response.json(
          { error: { details: [{ reason: 'API_KEY_INVALID' }] } },
          { status: 400 },
        );
      return request.url.endsWith('/models')
        ? Response.json({ data: [] })
        : new Response('Provider detail', { status: 503 });
    },
  });
  const auth = { header: 'Authorization', prefix: 'Bearer ', secret: () => 'catalog-fixture' };
  try {
    expect(
      await liveCatalogGet(new URL('/models', server.url).href, auth, new AbortController().signal),
    ).toEqual({ data: [] });
    expect(
      liveCatalogGet(new URL('/failure', server.url).href, auth, new AbortController().signal),
    ).rejects.toThrow('Live model lookup failed');
    const invalid = await liveCatalogGet(
      new URL('/invalid', server.url).href,
      auth,
      new AbortController().signal,
      classifier,
    ).catch((error: unknown) => error);
    expect(invalid).toMatchObject({ status: 400, invalidKey: true });
    expect(classifier?.({ error: { details: [] } })).toBe(false);
    expect(classifier?.(null)).toBe(false);
    const canceled = AbortSignal.abort();
    expect(liveCatalogGet(server.url.href, auth, canceled)).rejects.toThrow();
  } finally {
    await server.stop(true);
  }
});
