import { afterEach, expect, test } from 'bun:test';
import { readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateSettings } from '@ovh/core/contracts';
import { installationUpdateAdvice } from '../../packages/server/src/platform/installation-update';
import {
  releaseSettings,
  type ReleaseFetch,
} from '../../packages/server/src/platform/release-settings';
import { version } from '../../packages/server/src/version';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

async function settled(get: () => UpdateSettings | Promise<UpdateSettings>) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = await get();
    if (state.status !== 'checking') return state;
    await Bun.sleep(10);
  }
  throw new Error('Release check did not finish');
}

function releasePeer(reply: () => Response | Promise<Response>) {
  const outbound: { url: string; init: RequestInit }[] = [];
  const inbound: Request[] = [];
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      inbound.push(request);
      return reply();
    },
  });
  cleanup.push(() => void peer.stop(true));
  const releaseFetch: ReleaseFetch = (url, init) => {
    outbound.push({ url, init });
    return fetch(peer.url, init);
  };
  return { outbound, inbound, releaseFetch };
}

const release = (tag_name: string) => Response.json({ tag_name });

test.each([
  ['v0.8.9', 'current'],
  ['v0.9.0', 'current'],
  ['v0.9.0-rc.2', 'current'],
  ['v0.10.0', 'available'],
  ['v0.10.0 invalid tag', 'unavailable'],
] as const)('compares release %s against running 0.9.0', async (tag, status) => {
  const { home } = workspace();
  const peer = releasePeer(() => release(tag));
  const settings = releaseSettings(home, '0.9.0', peer.releaseFetch);
  expect(settings.get()).toEqual({ runningVersion: '0.9.0', enabled: true, status: 'checking' });
  const result = await settled(settings.get);
  expect(result).toMatchObject({ runningVersion: '0.9.0', status });
  if (status === 'available') {
    expect(result.availableVersion).toBe('0.10.0');
    expect(result.instructions).toContain('bun install --frozen-lockfile and bun run build');
  } else expect(result.availableVersion).toBeUndefined();
  expect(peer.inbound).toHaveLength(1);
});

test('shares the pending lookup and caches failure until the next refresh window', async () => {
  const { home } = workspace();
  const reply = Promise.withResolvers<void>();
  const peer = releasePeer(() => new Response('Offline', { status: 503 }));
  let now = 0;
  const settings = releaseSettings(
    home,
    '0.9.0',
    async (url, init) => {
      await reply.promise;
      return peer.releaseFetch(url, init);
    },
    () => now,
  );
  for (let view = 0; view < 10; view++) expect(settings.get().status).toBe('checking');
  reply.resolve();
  expect(await settled(settings.get)).toEqual({
    enabled: true,
    runningVersion: '0.9.0',
    status: 'unavailable',
  });
  now += 60 * 60 * 1000 - 1;
  expect(settings.get().status).toBe('unavailable');
  expect(peer.outbound).toHaveLength(1);
  now++;
  expect(settings.get().status).toBe('checking');
  expect((await settled(settings.get)).status).toBe('unavailable');
  expect(peer.outbound).toHaveLength(2);
});

test('a connection failure leaves the running version visible', async () => {
  const { home } = workspace();
  const settings = releaseSettings(home, '0.9.0', () =>
    Promise.reject(new Error('Fixture network failure')),
  );
  expect(settings.get().status).toBe('checking');
  expect(await settled(settings.get)).toEqual({
    enabled: true,
    runningVersion: '0.9.0',
    status: 'unavailable',
  });
});

test('an unreadable preference stops checks until the operator explicitly enables them', () => {
  const { home } = workspace();
  put(join(home, 'state/update-check.toml'), 'enabled = ');
  let requests = 0;
  const settings = releaseSettings(home, '0.9.0', () => {
    requests++;
    return Promise.resolve(release('v0.10.0'));
  });
  expect(settings.get().status).toBe('disabled');
  expect(requests).toBe(0);
  expect(settings.set({ enabled: true }).status).toBe('checking');
  expect(requests).toBe(1);
  settings.close();
});

test('the browser endpoint aborts a pending check and saves opt-out across server restart', async () => {
  const options = workspace();
  const reply = Promise.withResolvers<Response>();
  const peer = releasePeer(() => reply.promise);
  const start = () => {
    const app = startTestRuntime(options, { releaseFetch: peer.releaseFetch });
    cleanup.push(app.close);
    const endpoint = new URL('/v1/settings/updates', app.url);
    const put = (body: unknown, origin?: string) =>
      fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
        body: JSON.stringify(body),
      });
    return {
      app,
      put,
      async get() {
        const response = await fetch(endpoint);
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        return (await response.json()) as UpdateSettings;
      },
    };
  };
  const first = start();
  const origin = new URL(first.app.url).origin;
  expect((await fetch(new URL('/', origin))).status).toBe(200);
  for (const page of ['client-access', 'mcp']) {
    expect((await fetch(new URL(`/v1/settings/${page}`, origin))).status).toBe(200);
  }
  expect(peer.outbound).toHaveLength(0);
  expect((await first.put({ enabled: false })).status).toBe(403);
  expect((await first.put({ enabled: 'false' }, origin)).status).toBe(400);
  expect(await first.get()).toEqual({ enabled: true, runningVersion: version, status: 'checking' });
  const [outbound] = peer.outbound;
  expect(outbound?.url).toBe(
    'https://api.github.com/repos/oborchers/open-voice-harness/releases/latest',
  );
  expect(outbound?.init).toMatchObject({
    method: 'GET',
    credentials: 'omit',
    redirect: 'error',
    headers: { Accept: 'application/vnd.github+json' },
  });
  expect(outbound?.init.body).toBeUndefined();
  const disabled = { enabled: false, runningVersion: version, status: 'disabled' } as const;
  const response = await first.put({ enabled: false }, origin);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(disabled);
  expect(outbound?.init.signal?.aborted).toBe(true);
  reply.resolve(release('v0.10.0'));
  expect(await first.get()).toEqual(disabled);
  first.app.close();
  const second = start();
  expect(await second.get()).toEqual(disabled);
  expect(peer.outbound).toHaveLength(1);
});

test('update guidance reuses installation receipts without modifying files', () => {
  const { root } = workspace();
  const digest = 'a'.repeat(64);
  const archive = join(root, 'lib/ovh', digest, 'ovh');
  const launcher = join(root, 'bin/ovh');
  const brew = join(root, 'Cellar/ovh/0.9.0/libexec/ovh');
  put(archive, 'Archive binary');
  put(join(archive, '../.ovh-installer-receipt'), `ovh-installer-v1 ${digest}\n`);
  put(join(root, 'bin/baseline'), '');
  symlinkSync(archive, launcher);
  put(brew, 'Brew binary');
  put(join(brew, '../../INSTALL_RECEIPT.json'), '{"source":{"tap":"oborchers/tap"}}');
  expect(installationUpdateAdvice(archive)).toContain('Run ovh update.');
  expect(installationUpdateAdvice(brew)).toContain('Run brew upgrade --formula oborchers/tap/ovh.');
  expect(installationUpdateAdvice(join(root, 'missing'))).toContain('original installation method');
  expect(readFileSync(archive, 'utf8')).toBe('Archive binary');
  expect(readFileSync(brew, 'utf8')).toBe('Brew binary');
  expect(readlinkSync(launcher)).toBe(archive);
});
