import { afterEach, expect, test } from 'bun:test';
import { readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { UpdateNotice, UpdateSettings } from '@ovh/core/contracts';
import { installationUpdate } from '../../packages/server/src/platform/installation-update';
import {
  releaseSettings,
  type ReleaseFetch,
} from '../../packages/server/src/platform/release-settings';
import { version } from '../../packages/server/src/version';
import { lookedToday } from '../fixtures/releases';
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
  const settings = releaseSettings(home, '0.9.0', { request: peer.releaseFetch });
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
  const settings = releaseSettings(home, '0.9.0', {
    request: async (url, init) => {
      await reply.promise;
      return peer.releaseFetch(url, init);
    },
    now: () => now,
  });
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
  const settings = releaseSettings(home, '0.9.0', {
    request: () => Promise.reject(new Error('Fixture network failure')),
  });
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
  const settings = releaseSettings(home, '0.9.0', {
    request: () => {
      requests++;
      return Promise.resolve(release('v0.10.0'));
    },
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

test('a checkout’s command changes into it first, from any folder', () => {
  const { root } = workspace();
  const checkout = join(root, "it's ovh");
  put(join(checkout, 'bun.lock'), '');
  put(join(checkout, 'dist/index.js'), '');
  const { command } = installationUpdate(undefined, join(checkout, 'dist'));
  // The shell reads the quoted folder back as written.
  const change = command!.split(' && ')[0]!;
  const shell = Bun.spawnSync(['/bin/sh', '-c', `${change} && pwd`], { cwd: '/' });
  expect(shell.stdout.toString().trim()).toEndWith("/it's ovh");
  expect(installationUpdate(undefined, '/').command).toBeUndefined();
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
  expect(installationUpdate(archive).instructions).toContain('Run ovh update.');
  expect(installationUpdate(brew).instructions).toContain(
    'Run brew upgrade --formula oborchers/tap/ovh.',
  );
  expect(installationUpdate(join(root, 'missing')).instructions).toContain(
    'original installation method',
  );
  expect(readFileSync(archive, 'utf8')).toBe('Archive binary');
  expect(readFileSync(brew, 'utf8')).toBe('Brew binary');
  expect(readlinkSync(launcher)).toBe(archive);
});

/** A server's daily look, on a calendar and timers that the test moves itself. */
function daily(home: string, request: ReleaseFetch, running = '0.9.0') {
  const clock = { time: 1_800_000_000_000 };
  let next: { delay: number; work: () => void } | undefined;
  const lookups: Promise<unknown>[] = [];
  const found: (string | undefined)[] = [];
  const settings = releaseSettings(home, running, {
    // The answer is buffered first, so that one turn of the event loop finishes the lookup.
    request: (url, init) => {
      const answer = request(url, init).then(
        async (response) => new Response(await response.text(), response),
      );
      lookups.push(answer.catch(() => {}));
      return answer;
    },
    changed: () => found.push(settings.notice().availableVersion),
    wall: () => clock.time,
    timer: {
      after(delay, work) {
        const timer = { delay, work };
        next = timer;
        return () => {
          if (next === timer) next = undefined;
        };
      },
    },
  });
  cleanup.push(settings.close);
  return {
    settings,
    clock,
    /** What an open page was told to read again. */
    found,
    armed: () => next?.delay,
    /** Runs the pending timer and lets its lookup finish. */
    async run() {
      const due = next;
      next = undefined;
      clock.time += due?.delay ?? 0;
      due?.work();
      await Promise.all(lookups.splice(0));
      await Bun.sleep(0);
    },
  };
}

const hour = 60 * 60 * 1000;

test('looks at start without waiting, then once a day, also across restarts', async () => {
  const { home } = workspace();
  let tag = 'v0.10.0';
  const peer = releasePeer(() => release(tag));
  const first = daily(home, peer.releaseFetch);
  first.settings.watch();
  expect(peer.outbound).toHaveLength(0);
  expect(first.settings.notice()).toEqual({});
  await first.run();
  expect(first.found).toEqual(['0.10.0']);
  expect(first.settings.notice()).toEqual({
    availableVersion: '0.10.0',
    releaseNotesUrl: 'https://github.com/oborchers/open-voice-harness/releases/tag/v0.10.0',
    command: `cd '${resolve('.')}' && git pull && bun install --frozen-lockfile && bun run build`,
  });
  first.settings.close();

  const second = daily(home, peer.releaseFetch);
  second.clock.time = first.clock.time + hour;
  second.settings.watch();
  await second.run();
  expect(second.settings.notice().availableVersion).toBe('0.10.0');
  expect(peer.outbound).toHaveLength(1);
  for (let hours = 0; hours < 21; hours++) await second.run();
  expect(peer.outbound).toHaveLength(1);
  tag = 'v0.11.0';
  for (let hours = 0; hours < 3; hours++) await second.run();
  expect(peer.outbound).toHaveLength(2);
  expect(second.settings.notice().availableVersion).toBe('0.11.0');
  // Told once per new release, never for a look that found nothing new.
  expect(second.found).toEqual(['0.11.0']);
  // The updated server has nothing left to say about the release it now runs.
  expect(daily(home, peer.releaseFetch, '0.11.0').settings.notice()).toEqual({});
});

test('an unreachable GitHub stays silent, keeps the known release and is not asked again today', async () => {
  const { home } = workspace();
  lookedToday(home, '0.10.0');
  let requests = 0;
  const offline = () => {
    requests++;
    return Promise.reject(new Error('Fixture network failure'));
  };
  const later = daily(home, offline);
  later.clock.time = Date.now() + 25 * hour;
  later.settings.watch();
  await later.run();
  expect(requests).toBe(1);
  expect(later.settings.notice().availableVersion).toBe('0.10.0');
  const restarted = daily(home, offline);
  restarted.clock.time = later.clock.time + hour;
  restarted.settings.watch();
  await restarted.run();
  expect(requests).toBe(1);
});

test('a damaged record only costs one more lookup', async () => {
  const { home } = workspace();
  put(join(home, 'state/update-seen.toml'), 'checkedAt = ');
  const peer = releasePeer(() => release('v0.10.0'));
  const server = daily(home, peer.releaseFetch);
  server.settings.watch();
  await server.run();
  expect(peer.outbound).toHaveLength(1);
});

test('switched off, no request leaves and no notice remains', () => {
  const { home } = workspace();
  lookedToday(home, '0.10.0');
  const peer = releasePeer(() => release('v0.10.0'));
  const server = daily(home, peer.releaseFetch);
  server.settings.watch();
  expect(server.settings.notice().availableVersion).toBe('0.10.0');
  server.settings.set({ enabled: false });
  expect(server.settings.notice()).toEqual({});
  expect(server.armed()).toBeUndefined();
  const restarted = daily(home, peer.releaseFetch);
  restarted.clock.time += 48 * hour;
  restarted.settings.watch();
  expect(restarted.armed()).toBeUndefined();
  expect(peer.outbound).toHaveLength(0);
  restarted.settings.set({ enabled: true });
  expect(peer.outbound).toHaveLength(1);
  expect(restarted.armed()).toBe(0);
});

test('the browser reads the notice without making the server ask', async () => {
  const options = workspace();
  const peer = releasePeer(() => release('v999.0.0'));
  const app = startTestRuntime(options, { releaseFetch: peer.releaseFetch });
  cleanup.push(app.close);
  const read = async () => {
    const response = await fetch(new URL('/v1/settings/updates/notice', app.url));
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    return (await response.json()) as UpdateNotice;
  };
  expect(await read()).toEqual({});
  expect(peer.outbound).toHaveLength(0);
  app.releases.watch();
  let known: string | undefined;
  for (let attempt = 0; attempt < 200 && !known; attempt++) {
    await Bun.sleep(10);
    known = (await read()).availableVersion;
  }
  expect(known).toBe('999.0.0');
  // An open page hears of the find through the event stream.
  const announced = app.store.events(0).filter(({ type }) => type === 'config.changed');
  expect(announced.map(({ data }) => data)).toContainEqual({ fields: ['updates'] });
  expect(peer.outbound).toHaveLength(1);
});

async function startupOutput(home: string, terminal: boolean): Promise<string> {
  const command = [process.execPath, resolve('apps/cli/index.ts'), '--home', home, '--port', '0'];
  const flags = [...command, '--no-open'];
  let output = '';
  const decoder = new TextDecoder();
  if (terminal) {
    await using tty = new Bun.Terminal({
      data(_term, data) {
        output += decoder.decode(data);
      },
    });
    const child = Bun.spawn(flags, { terminal: tty });
    // The update line precedes the setup hint, which every fresh home prints last.
    for (let attempt = 0; attempt < 250 && !output.includes('ovh setup'); attempt++)
      await Bun.sleep(20);
    child.kill('SIGTERM');
    await child.exited;
    return output;
  }
  const child = Bun.spawn(flags, { stdout: 'pipe', stderr: 'pipe' });
  for await (const chunk of child.stdout) {
    output += decoder.decode(chunk);
    if (output.includes('ovh setup')) child.kill('SIGTERM');
  }
  await child.exited;
  return output;
}

test('ovh names a known newer release at a terminal and nowhere else', async () => {
  const { home } = workspace();
  lookedToday(home, '999.0.0');
  const line = 'OVH 999.0.0 is available. Update with: cd ';
  expect(await startupOutput(home, true)).toContain(line);
  const piped = await startupOutput(home, false);
  expect(piped).toContain('ovh setup');
  expect(piped).not.toContain('is available');
}, 20000);
