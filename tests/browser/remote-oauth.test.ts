import { expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startTestRuntime as start } from '../fixtures/runtime';
import { fakeIdp } from '../fixtures/oidc-provider';

function tlsFixture(cwd: string) {
  const key = join(cwd, 'tls.key');
  const cert = join(cwd, 'tls.crt');
  const generated = Bun.spawnSync(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  if (generated.exitCode !== 0) throw new Error('Could not generate the loopback TLS fixture');
  return { key: Bun.file(key), cert: Bun.file(cert) };
}

test('Chromium submits OAuth consent and reaches the external callback', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-oauth-'));
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(cwd, { force: true, recursive: true }),
  ];
  const home = join(cwd, 'home');
  const keyName = 'OVH_BROWSER_OAUTH_TEST_KEY';
  try {
    const idp = fakeIdp();
    cleanup.unshift(() => idp.stop());
    const tls = tlsFixture(cwd);
    const proxy = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls,
      fetch(request) {
        const { pathname, search } = new URL(request.url);
        return fetch(new URL(pathname + search, loopback), {
          method: request.method,
          headers: request.headers,
          redirect: 'manual',
          ...(request.body ? { body: request.body } : {}),
        });
      },
    });
    cleanup.unshift(() => proxy.stop(true));
    const connector = Bun.serve({
      hostname: 'localhost',
      port: 0,
      tls,
      fetch: () => new Response('Connector callback'),
    });
    cleanup.unshift(() => connector.stop(true));
    const origin = proxy.url.origin;
    const callback = new URL('/callback', connector.url).href;
    mkdirSync(home);
    process.env[keyName] = randomBytes(32).toString('base64url');
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[server]
public_url="${origin}"
[auth]
mode="oidc"
[auth.oidc]
issuer="${idp.issuer}"
client_id="test-client"
allowed_users=[{claim="sub",value="allowed"}]
[auth.remote_oauth]
enabled=true
encryption_key_env="${keyName}"
redirect_uris=["${callback}"]
`,
    );
    const runtime = start({ cwd, home, port: 0 });
    cleanup.unshift(runtime.close);
    const loopback = new URL(runtime.url);
    const registered = await fetch(new URL('/register', loopback), {
      method: 'POST',
      headers: { Host: proxy.url.host, 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [callback], token_endpoint_auth_method: 'none' }),
    });
    expect(registered.status).toBe(201);
    const { client_id } = (await registered.json()) as { client_id: string };
    const browser = await chromium.launch({ timeout: 5000 });
    cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    const authorize = new URL('/authorize', origin);
    authorize.search = new URLSearchParams({
      client_id,
      redirect_uri: callback,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update('a'.repeat(43)).digest('base64url'),
      state: 'browser-consent',
      resource: origin + '/mcp',
    }).toString();
    await page.goto(authorize.href);
    expect(page.url()).toBe(origin + '/oauth/consent');
    expect(await page.getByText(callback, { exact: false }).isVisible()).toBe(true);
    const submitted = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url() === origin + '/oauth/consent',
    );
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'POST' && candidate.url() === origin + '/oauth/consent',
    );
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    const request = await submitted;
    expect(request.postData()).toContain('decision=allow');
    expect((await request.allHeaders())['origin']).toBe(origin);
    const accepted = await response;
    expect(accepted.status()).toBe(303);
    expect(accepted.headers()['location']).toStartWith(callback + '?');
    const target = new URL(callback);
    await page.waitForURL(
      (url) => url.origin === target.origin && url.pathname === target.pathname,
      { timeout: 5000 },
    );
    const result = new URL(page.url());
    expect(result.searchParams.get('state')).toBe('browser-consent');
    expect(result.searchParams.get('iss')).toBe(origin + '/');
    expect(result.searchParams.get('code')).toBeTruthy();

    await page.goto(origin + '/');
    expect(await page.title()).toBe('Open Voice Harness');
    const protocol = await page.context().newCDPSession(page);
    const manifest = await protocol.send('Page.getAppManifest');
    expect(manifest.errors).toEqual([]);
    expect(JSON.parse(manifest.data ?? '{}')).toMatchObject({
      short_name: 'OVH',
      display: 'standalone',
    });
  } finally {
    delete process.env[keyName];
    for (const close of cleanup) await close();
  }
}, 15000);
