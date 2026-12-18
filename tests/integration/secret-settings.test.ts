import { expect, test, spyOn } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken, report } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import * as reportLog from '../../packages/server/src/platform/report-log';
import { fakeIdp } from '../fixtures/oidc-provider';

test('loopback settings writes only a profile reference and never returns its value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-settings-'));
  writeFileSync(
    join(root, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="fixture"\n[profile.live.adapters.gpt-live]\n[profile.live.adapters.gpt-live.secrets]\napi_key = "secret:VOICE_TOKEN"\n',
  );
  const values = new Map<string, string>();
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    {
      secrets: {
        registry: new Map([
          [
            'fixture',
            {
              get: (name: string) => Promise.resolve(values.get(name)),
              set: (name: string, value: string) => {
                values.set(name, value);
                return Promise.resolve();
              },
            },
          ],
        ]),
      },
    },
  );
  try {
    const page = await fetch(runtime.url + 'settings/secrets', { redirect: 'manual' });
    expect(page.status).toBe(303);
    expect(page.headers.get('location')).toBe('/settings/api-keys');
    const listed = await fetch(runtime.url + 'v1/settings/secrets');
    expect(listed.status).toBe(200);
    expect(await listed.text()).toContain('"set":false');
    expect((await fetch(runtime.url)).status).toBe(200);
    expect(
      (await fetch(runtime.url + 'settings/secrets', { headers: { Forwarded: 'for=127.0.0.1' } }))
        .status,
    ).toBe(403);
    const result = await fetch(runtime.url + 'settings/secrets', {
      method: 'POST',
      headers: { Origin: new URL(runtime.url).origin },
      body: new URLSearchParams({
        reference: 'live.gpt-live.api_key',
        value: 'synthetic-settings-sentinel',
      }),
    });
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain('synthetic-settings-sentinel');
    expect(values.get('VOICE_TOKEN')).toBe('synthetic-settings-sentinel');
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('settings denies token binding on loopback and public interfaces even with a valid bearer', async () => {
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const root = mkdtempSync(join(tmpdir(), 'ovh-settings-token-'));
    writeFileSync(
      join(root, 'config.toml'),
      `config_version=1\n[server]\nhost="${host}"\n[auth]\nmode="token"\n`,
    );
    const options = { cwd: root, home: root, port: 0 };
    const token = createToken(options, 'fixture');
    const runtime = start(options);
    try {
      const response = await fetch(
        runtime.url.replace('0.0.0.0', '127.0.0.1') + 'settings/secrets',
        {
          headers: { Host: new URL(runtime.url).host, Authorization: `Bearer ${token}` },
        },
      );
      expect(response.status).toBe(host === '127.0.0.1' ? 403 : 401);
    } finally {
      runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('sentinel stays out of responses, console, report log and report after success and store failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-settings-sentinel-'));
  writeFileSync(
    join(root, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="fixture"\n[profile.live.adapters.gpt-live]\n[profile.live.adapters.gpt-live.secrets]\napi_key = "secret:VOICE_TOKEN"\n',
  );
  const sentinel = 'synthetic-settings-sentinel-never-echo';
  const options = { cwd: root, home: root, port: 0 };
  let value: string | undefined;
  let failed = false;
  const logs: unknown[][] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(args);
    }),
  );
  const runtime = start(options, {
    secrets: {
      registry: new Map([
        [
          'fixture',
          {
            get: () => (failed ? Promise.reject(new Error(sentinel)) : Promise.resolve(value)),
            set: (_name: string, input: string) => {
              if (failed) return Promise.reject(new Error(input));
              value = input;
              return Promise.resolve();
            },
          },
        ],
      ]),
    },
  });
  try {
    const call = (path: string, init?: RequestInit) => fetch(runtime.url + path, init);
    const write = () =>
      call('settings/secrets', {
        method: 'POST',
        headers: { Origin: new URL(runtime.url).origin },
        body: new URLSearchParams({ reference: 'live.gpt-live.api_key', value: sentinel }),
      });
    const responses = [
      await call('v1/settings/secrets'),
      await write(),
      await call('v1/settings/secrets'),
      await call('v1/config/effective'),
    ];
    failed = true;
    responses.push(await write(), await call('v1/settings/secrets'));
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 500, 200]);
    for (const response of responses) {
      expect(await response.text()).not.toContain(sentinel);
      expect(JSON.stringify([...response.headers])).not.toContain(sentinel);
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('location')).toBeNull();
    }
    const events = runtime.store.events(0);
    expect(events.filter((event) => event.type === 'secret.updated')).toHaveLength(1);
    expect(events.find((event) => event.type === 'secret.updated')!.data).toEqual({
      name: 'VOICE_TOKEN',
      store: 'fixture',
      actor: 'local',
    });
    const logSpy = spyOn(reportLog, 'readReportLog');
    try {
      const log = reportLog.readReportLog(
        join(root, 'state/runtime.sqlite'),
        root,
        events[0]!.sessionId,
      );
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(log)).not.toContain(sentinel);
      expect(JSON.stringify(report(options))).not.toContain(sentinel);
    } finally {
      logSpy.mockRestore();
    }
    expect(JSON.stringify(events)).not.toContain(sentinel);
    expect(JSON.stringify(logs)).not.toContain(sentinel);
  } finally {
    runtime.close();
    spies.forEach((spy) => spy.mockRestore());
    rmSync(root, { recursive: true, force: true });
  }
});

test('OIDC settings accepts a real authenticated cookie alongside the voice page', async () => {
  const idp = fakeIdp();
  const root = mkdtempSync(join(tmpdir(), 'ovh-settings-oidc-'));
  const publicOrigin = 'https://harness.example';
  writeFileSync(
    join(root, 'config.toml'),
    `config_version=1
[server]
host="0.0.0.0"
public_url="${publicOrigin}"
[auth]
mode="oidc"
[auth.oidc]
issuer="${idp.issuer}"
client_id="test-client"
allowed_users=[{claim="sub",value="allowed"}]
[profile]
secret_store="fixture"
[profile.live.adapters.gpt-live]
[profile.live.adapters.gpt-live.secrets]
api_key = "secret:VOICE_TOKEN"
`,
  );
  const values = new Map<string, string>();
  const options = { cwd: root, home: root, port: 0 };
  const token = createToken(options, 'fixture');
  const runtime = start(options, {
    secrets: {
      registry: new Map([
        [
          'fixture',
          {
            get: (name: string) => Promise.resolve(values.get(name)),
            set: (name: string, value: string) => {
              values.set(name, value);
              return Promise.resolve();
            },
          },
        ],
      ]),
    },
  });
  const call = (path: string, headers: HeadersInit = {}, method = 'GET', body?: BodyInit) =>
    fetch(runtime.url.replace('0.0.0.0', '127.0.0.1') + path, {
      method,
      ...(body ? { body } : {}),
      redirect: 'manual',
      headers: { Host: 'harness.example', ...Object.fromEntries(new Headers(headers)) },
    });
  try {
    for (const path of ['settings/secrets', 'v1/settings/secrets']) {
      expect((await call(path)).status).toBe(401);
      expect((await call(path, { Authorization: `Bearer ${token}` })).status).toBe(401);
    }
    const login = await call('auth/login');
    const provider = await fetch(login.headers.get('location')!, { redirect: 'manual' });
    const callback = new URL(provider.headers.get('location')!);
    const signedIn = await call(callback.pathname.slice(1) + callback.search, {
      Cookie: login.headers.getSetCookie()[0]!,
    });
    expect(signedIn.status).toBe(303);
    const cookie = signedIn.headers
      .getSetCookie()
      .find((item) => item.startsWith('__Host-ovh-session='))!;
    expect((await call('v1/settings/secrets', { Cookie: cookie })).status).toBe(200);
    expect((await call('v1/settings/approvals')).status).toBe(401);
    expect(await (await call('v1/settings/approvals', { Cookie: cookie })).json()).toEqual({
      mode: 'ask',
    });
    const mode = await call(
      'v1/settings/approvals',
      { Cookie: cookie, Origin: publicOrigin },
      'PUT',
      JSON.stringify({ mode: 'auto' }),
    );
    expect(mode.status).toBe(200);
    expect(await mode.json()).toEqual({ mode: 'auto' });
    expect(
      (
        await call(
          'v1/settings/approvals',
          { Cookie: cookie, Origin: 'https://foreign.example' },
          'PUT',
          JSON.stringify({ mode: 'ask' }),
        )
      ).status,
    ).toBe(403);

    const response = await call(
      'settings/secrets',
      { Cookie: cookie, Origin: publicOrigin },
      'POST',
      new URLSearchParams({ reference: 'live.gpt-live.api_key', value: 'synthetic-oidc-value' }),
    );
    expect(response.status).toBe(200);
    expect(values.get('VOICE_TOKEN')).toBe('synthetic-oidc-value');
    expect(runtime.store.events(0).find((event) => event.type === 'secret.updated')!.data).toEqual({
      name: 'VOICE_TOKEN',
      store: 'fixture',
      actor: 'sub:allowed',
    });
    const voice = await call('', { Cookie: cookie });
    expect(voice.status).toBe(200);
    // The key link is rendered by the client; tests/unit/web-ui.test.tsx covers it.
    const script = /src="(\/assets\/[a-f0-9]{64}\/client\.js)"/.exec(await voice.text())?.[1];
    expect(script).toBeString();
    expect(voice.headers.get('cache-control')).toBe('no-store');
    const asset = await call(script!.slice(1), { Cookie: cookie });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect((await call(script!.slice(1))).status).toBe(401);
    expect((await call('v1/setup', { Cookie: cookie })).headers.get('cache-control')).toBe(
      'no-store',
    );
  } finally {
    runtime.close();
    await idp.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
