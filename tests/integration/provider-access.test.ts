import { afterEach, expect, test } from 'bun:test';
import type {
  LiveAuthorization,
  LiveSettingsInput,
  ProviderCredential,
  SecretSlotList,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { cleanup, put, workspace } from './mcp-helpers';
import { join } from 'node:path';
import { configuration } from '../../packages/server/src/bootstrap/configuration';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import {
  previewTransition,
  applyTransition,
  restoreTransition,
} from '../../packages/server/src/bootstrap/migrate-settings';
import { liveSecrets, workspaceSecrets } from '../../packages/server/src/bootstrap/secrets';
import { LiveCatalogError } from '../../packages/server/src/platform/provider';

const gpt = 'live.gpt-live.api_key';
const gemini = 'live.gemini-live.api_key';
const sentinel = 'synthetic-provider-access-value';
const other = 'synthetic-independent-value';
const keyName = 'VOICE_TOKEN';
const config = (geminiReference: string) => `[profile]
secret_store="fixture"
[profile.live]
adapter="fake"
[profile.live.adapters.gpt-live.secrets]
api_key="secret:${keyName}"
[profile.live.adapters.gemini-live.secrets]
api_key="${geminiReference}"
`;

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture(geminiReference: string) {
  const options = workspace(config(geminiReference));
  const values = new Map<string, string>([[keyName, sentinel]]);
  const environment = new Map<string, string>([[keyName, other]]);
  const reads: string[] = [];
  const calls: { host: string; key: string; header: string }[] = [];
  let verdict: 'accept' | 'reject' | 'network' | 'forbidden' = 'accept';
  let unreadable: string | undefined;
  const store = (id: string, values: Map<string, string>) => ({
    get(name: string) {
      reads.push(`${id}:${name}`);
      if (name === unreadable) return Promise.reject(new Error(sentinel));
      return Promise.resolve(values.get(name));
    },
    set(name: string, value: string) {
      values.set(name, value);
      return Promise.resolve();
    },
  });
  const ports = {
    secrets: {
      registry: new Map([
        ['fixture', store('fixture', values)],
        ['env', store('env', environment)],
      ]),
    },
    async liveModelGet(url: string, auth: LiveAuthorization) {
      const host = new URL(url).hostname;
      calls.push({ host, key: await auth.secret(), header: auth.header });
      if (verdict === 'network') throw new Error(sentinel);
      if (verdict === 'reject')
        throw new LiveCatalogError(host === 'api.openai.com' ? 401 : 400, true);
      if (verdict === 'forbidden') throw new LiveCatalogError(403);
      return host === 'api.openai.com'
        ? { data: [{ id: 'gpt-live-1.1' }] }
        : {
            models: [
              { name: 'models/gemini-live-1', supportedGenerationMethods: ['bidiGenerateContent'] },
            ],
          };
    },
  };
  let runtime = start(options, ports);
  cleanup.push(() => runtime.close());
  const list = async () => {
    const response = await fetch(new URL('/v1/settings/secrets', runtime.url));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.text();
    expect(body).not.toContain(sentinel);
    expect(body).not.toContain(other);
    return JSON.parse(body) as SecretSlotList;
  };
  function post(
    path: string,
    body: BodyInit,
    contentType?: string,
    origin = new URL(runtime.url).origin,
  ) {
    return fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: { Origin: origin, ...(contentType ? { 'Content-Type': contentType } : {}) },
      body,
    });
  }
  return {
    options,
    values,
    environment,
    reads,
    calls,
    list,
    ports,
    verdict(next: typeof verdict) {
      verdict = next;
    },
    unreadable(name: string) {
      unreadable = name;
    },
    restart() {
      runtime.close();
      runtime = start(options, ports);
    },
    save(reference: string, value: string, fields: Record<string, string> = {}, origin?: string) {
      return post(
        '/settings/secrets',
        new URLSearchParams({ reference, value, ...fields }),
        undefined,
        origin,
      );
    },
    check(entry: ProviderCredential) {
      return post(
        '/v1/settings/secrets/check',
        JSON.stringify({
          reference: entry.reference,
          target: entry.writeTarget,
        }),
        'application/json',
      );
    },
    async setRoles(modelRoles: NonNullable<LiveSettingsInput['modelRoles']>) {
      const response = await fetch(new URL('/v1/settings/live?catalog=false', runtime.url), {
        method: 'PUT',
        headers: { Origin: new URL(runtime.url).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelRoles }),
      });
      expect(response.status).toBe(200);
    },
    callStatus: () => fetch(new URL('/v1/call', runtime.url)),
  };
}

function row(list: SecretSlotList, reference: string): ProviderCredential {
  return list.providers!.find((item) => item.reference === reference)!;
}
const syntheticKey = (entry: ProviderCredential) => ({ target: entry.writeTarget });

test('an unreadable source leaves the other provider visible and cannot be overwritten', async () => {
  const f = fixture('secret:OTHER');
  expect(row(await f.list(), gemini)).toMatchObject({
    status: 'missing',
    shared: [],
    writable: true,
  });
  f.unreadable('OTHER');
  const list = await f.list();
  expect(row(list, gpt)).toMatchObject({ status: 'unverified', shared: [], writable: true });
  expect(row(list, gemini)).toMatchObject({
    status: 'unreadable',
    shared: [],
    writable: false,
    separateKey: false,
  });
  expect(list.keys.find(({ reference }) => reference === gemini)).toBeUndefined();
  expect((await f.save(gpt, other, syntheticKey(row(list, gpt)))).status).toBe(200);
  expect((await f.save(gemini, sentinel)).status).toBe(500);
  expect(f.values.get('OTHER')).toBeUndefined();
  expect(f.calls).toEqual([]);
});

test('same name in different stores is independent and environment writes are refused', async () => {
  const f = fixture(`env:${keyName}`);
  const list = await f.list();
  expect(row(list, gpt)).toMatchObject({
    name: keyName,
    source: 'fixture',
    shared: [],
    writable: true,
  });
  expect(row(list, gemini)).toMatchObject({
    name: keyName,
    source: 'env',
    shared: [],
    writable: false,
  });
  const previous = f.environment.get(keyName);
  expect((await f.save(gemini, sentinel)).status).toBe(400);
  expect((await f.save(gpt, 'synthetic-replacement', syntheticKey(row(list, gpt)))).status).toBe(
    200,
  );
  expect(f.environment.get(keyName)).toBe(previous);
  expect(f.calls).toEqual([]);
});

test('shared replacement needs an impact snapshot and a separate key preserves the other use', async () => {
  const f = fixture(`secret:${keyName}`);
  const list = await f.list();
  expect(f.reads).toEqual([`fixture:${keyName}`]);
  const openai = row(list, gpt);
  const google = row(list, gemini);
  expect(openai).toMatchObject({ shared: [gemini], status: 'unverified', separateKey: true });
  expect(google).toMatchObject({ shared: [gpt], status: 'unverified', separateKey: true });
  expect((await f.save(gemini, other)).status).toBe(409);
  expect(
    (
      await f.save(
        gemini,
        other,
        { ...syntheticKey(google), separate: 'true' },
        'https://foreign.example',
      )
    ).status,
  ).toBe(403);
  expect((await f.save(gpt, 'synthetic-confirmed', syntheticKey(openai))).status).toBe(200);
  expect(f.values.get(keyName)).toBe('synthetic-confirmed');

  expect((await f.save(gemini, other, { ...syntheticKey(google), separate: 'true' })).status).toBe(
    200,
  );
  expect((await f.save(gemini, other, { ...syntheticKey(google), separate: 'true' })).status).toBe(
    409,
  );
  expect((await f.save(gpt, other, syntheticKey(openai))).status).toBe(409);
  const updated = await f.list();
  expect(row(updated, gpt)).toMatchObject({ source: 'fixture', shared: [] });
  expect(row(updated, gemini)).toMatchObject({ source: 'file', shared: [], status: 'unverified' });
  expect(f.values.get(keyName)).toBe('synthetic-confirmed');
  expect(f.calls).toEqual([]);
  f.restart();
  expect(await f.list()).toEqual(updated);

  const loaded = configuration(f.options);
  const registry = liveRegistry();
  for (const { descriptor } of registry.setupProviders) {
    const key = await liveSecrets(
      loaded.config.values.profile,
      descriptor,
      workspaceSecrets(loaded, f.ports.secrets),
    ).resolve('api_key')();
    expect(key).toBe(descriptor.id === 'gpt-live' ? 'synthetic-confirmed' : other);
  }
  registry.close();
});

test('only an explicit catalog check contacts the correct adapter and keeps evidence across restart', async () => {
  const f = fixture(`env:${keyName}`);
  const list = await f.list();
  expect(f.calls).toEqual([]);
  expect(await (await f.callStatus()).json()).toEqual({ call: null });
  const openai = row(list, gpt);
  const google = row(list, gemini);
  expect(await (await f.check(openai)).json()).toEqual({ status: 'verified' });
  f.verdict('reject');
  expect(await (await f.check(google)).json()).toEqual({ status: 'rejected' });
  expect(f.calls).toEqual([
    { host: 'api.openai.com', key: sentinel, header: 'Authorization' },
    { host: 'generativelanguage.googleapis.com', key: other, header: 'x-goog-api-key' },
  ]);
  f.restart();
  expect(row(await f.list(), gpt).status).toBe('verified');
  expect(row(await f.list(), gemini).status).toBe('rejected');
  f.verdict('network');
  expect(await (await f.check(openai)).json()).toEqual({ status: 'inconclusive' });
  expect(row(await f.list(), gpt).status).toBe('verified');
  f.environment.set(keyName, 'synthetic-rotated');
  expect(row(await f.list(), gemini).status).toBe('unverified');
  f.verdict('forbidden');
  expect(await (await f.check(google)).json()).toEqual({ status: 'forbidden' });
  expect(row(await f.list(), gemini).status).toBe('unverified');
  expect(await (await f.callStatus()).json()).toEqual({ call: null });
});

test('import preview and apply preserve provider references until explicitly restored', async () => {
  const options = workspace('default_profile="one"\n');
  const edit = (name: string, store: string, key: string) =>
    put(
      join(options.home, 'profiles', name, 'profile.toml'),
      `config_version=1
[profile]
secret_store="${store}"
[profile.live]
adapter="fake"
[profile.live.adapters.gpt-live.secrets]
api_key="secret:${key}"
[profile.live.adapters.gemini-live.secrets]
api_key="env:${key}"
`,
    );
  edit('one', 'fixture-one', 'FIRST');
  edit('two', 'fixture-two', 'SECOND');
  const reads: string[] = [];
  const stores = new Map(
    ['fixture-one', 'fixture-two', 'env'].map((store) => [
      store,
      {
        get(name: string) {
          reads.push(`${store}:${name}`);
          return Promise.resolve(store === 'fixture-two' ? sentinel : undefined);
        },
        set() {
          return Promise.reject(new Error('Unexpected write'));
        },
      },
    ]),
  );
  const list = async (profile?: string) => {
    const runtime = start(
      { ...options, ...(profile ? { profile } : {}) },
      { secrets: { registry: stores } },
    );
    try {
      const response = await fetch(new URL('/v1/settings/secrets', runtime.url));
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).not.toContain(sentinel);
      const data = JSON.parse(body) as SecretSlotList;
      return [row(data, gpt), row(data, gemini)];
    } finally {
      runtime.close();
    }
  };
  const before = await list();
  const other = await list('two');
  expect(other).not.toEqual(before);
  expect(other[0]).toMatchObject({
    name: 'SECOND',
    source: 'fixture-two',
    status: 'unverified',
    shared: [],
  });
  expect(other[1]).toMatchObject({ name: 'SECOND', source: 'env', status: 'missing', shared: [] });
  reads.length = 0;
  const plan = previewTransition({ ...options, profile: 'two' }).match(
    /migrate apply (two\.[a-f0-9]{64})/,
  )?.[1];
  expect(plan).toBeDefined();
  applyTransition(options, plan!);
  expect(reads).toEqual([]);
  // The snapshot includes a private target scoped to the working folder and chosen profile.
  expect(await list()).toEqual(other);
  expect(await list('one')).toEqual(before);
  edit('two', 'fixture-one', 'EDITED');
  expect(await list()).toEqual(other);
  expect(await list('two')).not.toEqual(other);
  restoreTransition(options);
  expect(await list()).toEqual(before);
});

test('unused summary aliases leave legacy writes available and active title sharing requires its impact snapshot', async () => {
  const f = fixture('secret:OTHER');
  const initial = await f.list();
  const originalVoice = row(initial, gpt);
  expect(originalVoice.shared).toEqual([]);
  expect(initial.providers?.some((provider) => provider.reference === 'summary.api_key')).toBe(
    false,
  );
  expect((await f.save(gpt, 'synthetic-initial-update')).status).toBe(200);
  await f.setRoles({ titles: 'summary' });
  const titleOnly = await f.list();
  const titleVoice = row(titleOnly, gpt);
  expect(titleVoice.shared).toContain('summary.api_key');
  expect(row(titleOnly, 'summary.api_key').use).toContain('conversation titles');
  expect(titleVoice.writeTarget).not.toBe(originalVoice.writeTarget);
  expect((await f.save(gpt, other)).status).toBe(409);
  expect((await f.save(gpt, other, syntheticKey(originalVoice))).status).toBe(409);
  expect((await f.save(gpt, other, syntheticKey(titleVoice))).status).toBe(200);
  await f.setRoles({ summaries: true });
  expect(row(await f.list(), 'summary.api_key').use).toBe('Summaries, conversation titles');
  await f.setRoles({ summaries: false });
  f.restart();
  const restored = await f.list();
  expect(row(restored, gpt).writeTarget).toBe(titleVoice.writeTarget);
  expect(row(restored, 'summary.api_key').use).toBe(row(titleOnly, 'summary.api_key').use);
  expect(row(restored, gpt).shared).toContain('summary.api_key');
  await f.setRoles({ titles: 'off' });
  const disabled = await f.list();
  expect(disabled.providers?.some((provider) => provider.reference === 'summary.api_key')).toBe(
    false,
  );
  expect(row(disabled, gpt).shared).toEqual([]);
  expect(row(disabled, gpt).writeTarget).toBe(originalVoice.writeTarget);
  expect((await f.save(gpt, 'synthetic-final-update')).status).toBe(200);
  expect(f.calls).toEqual([]);
});

test('a separately configured disabled summary credential stays visible and repairable', async () => {
  const f = fixture('secret:OTHER');
  put(
    join(f.options.home, 'config.toml'),
    'config_version=1\n' +
      config('secret:OTHER') +
      '\n[profile.summary]\nadapter="responses"\nenabled=false\napi_key="secret:SUMMARY_TOKEN"\n',
  );
  f.restart();
  const before = await f.list();
  expect(row(before, 'summary.api_key')).toMatchObject({
    name: 'SUMMARY_TOKEN',
    status: 'missing',
    writable: true,
    shared: [],
    use: 'Summaries (off)',
  });
  expect(row(before, gpt).shared).toEqual([]);
  expect((await f.save('summary.api_key', 'synthetic-summary-repair')).status).toBe(200);
  expect(f.values.get('SUMMARY_TOKEN')).toBe('synthetic-summary-repair');
  expect(f.values.get(keyName)).toBe(sentinel);
  expect(row(await f.list(), 'summary.api_key').status).toBe('unverified');
  expect(f.calls).toEqual([]);
});
