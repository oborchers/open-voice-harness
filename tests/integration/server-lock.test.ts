import { expect, test } from 'bun:test';
import {
  realpathSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  existsSync,
} from 'node:fs';
import { lookedToday } from '../fixtures/releases';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start, launch } from '@ovh/server';
import {
  serverLock,
  ServerRunning,
  recoverServer,
} from '../../packages/server/src/platform/server-lock';

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-lock-')));
  writeFileSync(join(home, 'config.toml'), 'config_version=1\n[profile.live]\nadapter="fake"\n');
  return { home, cwd: home, port: 0 };
}
test('same home and aliases reject a second runtime before database access; independent homes run', async () => {
  const options = setup();
  const other = setup();
  const first = start(options);
  const second = start(other);
  const path = join(options.home, 'state/runtime.sqlite');
  const before = readFileSync(path);
  const alias = join(other.home, 'alias');
  symlinkSync(options.home, alias, 'dir');
  try {
    expect(() => start({ ...options, home: alias, fresh: true })).toThrow(first.url);
    expect(readFileSync(path)).toEqual(before);
    expect(launch(options, false)).rejects.toThrow(first.url);
    expect((await fetch(first.url + 'v1/session')).status).toBe(200);
  } finally {
    first.close();
    first.close();
    second.close();
    rmSync(options.home, { recursive: true, force: true });
    rmSync(other.home, { recursive: true, force: true });
  }
});
test('startup failure releases ownership and unpublished live owners remain protected', async () => {
  const options = setup();
  try {
    expect(() => start({ ...options, profile: 'missing' })).toThrow('Profile not found');
    expect(existsSync(join(options.home, 'server.lock'))).toBe(false);
    const lock = serverLock(options.home);
    try {
      expect(() => serverLock(options.home)).toThrow('startup in progress');
      const owner = JSON.parse(
        readFileSync(join(options.home, 'server.lock'), 'utf8'),
      ) as ServerRunning['owner'];
      expect(await recoverServer(new ServerRunning(join(options.home, 'server.lock'), owner))).toBe(
        false,
      );
    } finally {
      lock.release();
    }
    const result = await launch(options, false);
    await result.open();
    result.runtime.close();
  } finally {
    rmSync(options.home, { recursive: true, force: true });
  }
});
test('reused PID with foreign service is recovered without accepting its response as OVH', async () => {
  const options = setup();
  const foreign = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => new Response('other service'),
  });
  try {
    writeFileSync(
      join(options.home, 'server.lock'),
      JSON.stringify({
        pid: process.pid,
        id: 'old',
        url: foreign.url.toString(),
        port: foreign.port,
      }),
    );
    const result = await launch(options, false);
    result.runtime.close();
    writeFileSync(
      join(options.home, 'server.lock'),
      JSON.stringify({
        pid: process.pid,
        id: 'old',
        url: foreign.url.toString(),
        port: foreign.port,
      }),
    );
    await foreign.stop(true);
    const restarted = await launch(options, false);
    restarted.runtime.close();
  } finally {
    await foreign.stop(true);
    rmSync(options.home, { recursive: true, force: true });
  }
});
async function childStart(home: string) {
  lookedToday(home);
  const child = Bun.spawn(
    [process.execPath, resolve('apps/cli/index.ts'), '--home', home, '--port', '0'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  const reader = child.stdout.getReader();
  let output = '';
  while (!output.includes('\n')) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error(await new Response(child.stderr).text());
    output += new TextDecoder().decode(chunk.value);
  }
  reader.releaseLock();
  clearTimeout(timer);
  return { child, url: output.trim() };
}
test('CLI duplicate exits immediately with address, SIGKILL and SIGTERM allow restart', async () => {
  const options = setup();
  let child: Awaited<ReturnType<typeof childStart>>['child'] | undefined;
  try {
    const running = await childStart(options.home);
    child = running.child;
    const duplicate = Bun.spawn(
      [process.execPath, resolve('apps/cli/index.ts'), '--home', options.home, '--port', '0'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    expect(await duplicate.exited).toBe(1);
    expect(await new Response(duplicate.stderr).text()).toContain(running.url);
    child.kill('SIGKILL');
    await child.exited;
    child = (await childStart(options.home)).child;
    child.kill('SIGTERM');
    expect(await child.exited).toBe(0);
    expect(existsSync(join(options.home, 'server.lock'))).toBe(false);
  } finally {
    if (child?.exitCode === null) {
      child.kill('SIGKILL');
      await child.exited;
    }
    rmSync(options.home, { recursive: true, force: true });
  }
}, 20000);

test('browser opt-in opens the new or existing listener and reports launcher failure', async () => {
  const options = setup();
  const oldPath = process.env.PATH;
  const oldMarker = process.env.OVH_BROWSER_MARKER;
  const oldExit = process.env.OVH_BROWSER_EXIT;
  const marker = join(options.home, 'opened');
  const { chmodSync, mkdirSync, copyFileSync } = await import('node:fs');
  const { openBrowser } = await import('../../packages/server/src/platform/browser-open');
  const tools = join(options.home, 'tools');
  mkdirSync(tools);
  for (const name of ['open', 'xdg-open']) {
    copyFileSync('tests/fixtures/browser-launcher.sh', join(tools, name));
    chmodSync(join(tools, name), 0o700);
  }
  process.env.PATH = tools;
  process.env.OVH_BROWSER_MARKER = marker;
  const result = await launch(options, true);
  try {
    await result.open();
    expect(readFileSync(marker, 'utf8').trim()).toBe(result.runtime.url);
    try {
      await launch(options, true);
    } catch {
      /* expected existing server */
    }
    expect(readFileSync(marker, 'utf8').trim()).toBe(result.runtime.url);
    process.env.OVH_BROWSER_EXIT = 'block';
    const began = Date.now();
    try {
      await launch(options, true);
    } catch {
      /* duplicate exits even if launcher blocks */
    }
    expect(Date.now() - began).toBeLessThan(2500);
    process.env.OVH_BROWSER_EXIT = '1';
    await openBrowser(result.runtime.url);
    process.env.PATH = join(options.home, 'absent');
    await openBrowser(result.runtime.url);
  } finally {
    result.runtime.close();
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    if (oldMarker === undefined) delete process.env.OVH_BROWSER_MARKER;
    else process.env.OVH_BROWSER_MARKER = oldMarker;
    if (oldExit === undefined) delete process.env.OVH_BROWSER_EXIT;
    else process.env.OVH_BROWSER_EXIT = oldExit;
    rmSync(options.home, { recursive: true, force: true });
  }
});

test('health timeout preserves a living owner and localhost probes IPv6 too', async () => {
  const options = setup();
  const lock = join(options.home, 'server.lock');
  let slow = true;
  const service = Bun.serve({
    hostname: '::1',
    port: 0,
    async fetch() {
      if (slow) await Bun.sleep(1200);
      return new Response('ipv6-owner');
    },
  });
  const owner = {
    pid: process.pid,
    id: 'ipv6-owner',
    url: `http://localhost:${service.port}/`,
    port: service.port!,
  };
  try {
    writeFileSync(lock, JSON.stringify(owner));
    expect(await recoverServer(new ServerRunning(lock, owner))).toBe(false);
    expect(existsSync(lock)).toBe(true);
    slow = false;
    expect(await recoverServer(new ServerRunning(lock, owner))).toBe(false);
    expect(existsSync(lock)).toBe(true);
    expect(
      await recoverServer(new ServerRunning(lock, { ...owner, url: 'http://192.0.2.1:99/' })),
    ).toBe(false);
  } finally {
    await service.stop(true);
    rmSync(options.home, { recursive: true, force: true });
  }
});
test('corrupt lock fails closed without database creation; lost ownership does not remove a replacement', async () => {
  const options = setup();
  const path = join(options.home, 'server.lock');
  try {
    writeFileSync(path, '{');
    expect(() => start(options)).toThrow();
    expect(existsSync(join(options.home, 'state'))).toBe(false);
    rmSync(path);
    const lock = serverLock(options.home);
    writeFileSync(path, JSON.stringify({ pid: process.pid, id: 'replacement' }));
    lock.release();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ id: 'replacement' });
    const retired = { pid: process.pid, id: 'old', url: 'http://127.0.0.1:1/', port: 1 };
    expect(await recoverServer(new ServerRunning(path, retired))).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ id: 'replacement' });
    expect(
      launch({ ...options, home: join(options.home, 'bad-home'), profile: 'missing' }, false),
    ).rejects.toThrow('Profile not found');
  } finally {
    rmSync(options.home, { recursive: true, force: true });
  }
});

test('simultaneous CLI starts select one owner, including after a crash', async () => {
  const options = setup();
  const active: Awaited<ReturnType<typeof childStart>>['child'][] = [];
  try {
    for (const crashed of [false, true]) {
      if (crashed)
        writeFileSync(
          join(options.home, 'server.lock'),
          JSON.stringify({ pid: 2147483647, id: 'dead-owner' }),
        );
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => childStart(options.home)),
      );
      const winners = results.filter((result) => result.status === 'fulfilled');
      active.push(...winners.map((result) => result.value.child));
      expect(winners).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(3);
      const winner = winners[0]!;
      expect((await fetch(winner.value.url + 'v1/session')).status).toBe(200);
      winner.value.child.kill('SIGTERM');
      expect(await winner.value.child.exited).toBe(0);
    }
  } finally {
    for (const child of active)
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await child.exited;
      }
    rmSync(options.home, { recursive: true, force: true });
  }
}, 15000);

test('publishing failure closes the listener and store before releasing home ownership', async () => {
  const fs = (await import('node:fs')).default;
  const { spyOn } = await import('bun:test');
  const { Store } = await import('@ovh/core');
  const options = setup();
  const reservation = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = reservation.port!;
  await reservation.stop(true);
  const original = fs.renameSync;
  const close = spyOn(Store.prototype, 'close');
  const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to) === join(options.home, 'server.lock'))
      throw new Error('simulated publish failure');
    return original(from, to);
  });
  try {
    let failure = '';
    try {
      start({ ...options, port }).close();
    } catch (error) {
      failure = (error as Error).message;
    }
    expect(failure).toBe('simulated publish failure');
    expect(close).toHaveBeenCalled();
    expect(existsSync(join(options.home, 'server.lock'))).toBe(false);
    expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  } finally {
    rename.mockRestore();
    close.mockRestore();
    rmSync(options.home, { recursive: true, force: true });
  }
});

test('stale cleanup restores an unexpected owner moved into its tombstone', async () => {
  const fs = (await import('node:fs')).default;
  const { spyOn } = await import('bun:test');
  const options = setup();
  const path = join(options.home, 'server.lock');
  writeFileSync(path, JSON.stringify({ pid: 2147483647, id: 'dead-owner' }));
  const original = fs.renameSync;
  let replaced = false;
  const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (!replaced && String(from) === path) {
      replaced = true;
      writeFileSync(path, JSON.stringify({ pid: process.pid, id: 'new-owner' }));
    }
    original(from, to);
  });
  try {
    expect(() => serverLock(options.home)).toThrow('already running');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ id: 'new-owner' });
    rename.mockRestore();
    rmSync(path);
    const lock = serverLock(options.home);
    lock.release();
    lock.release();
    writeFileSync(path, JSON.stringify({ pid: 2147483647, id: 'dead-owner' }));
    const recovered = serverLock(options.home);
    recovered.release();
  } finally {
    rename.mockRestore();
    rmSync(options.home, { recursive: true, force: true });
  }
});

test('the call command rejects unsupported and malformed responses from a verified local instance', async () => {
  const { endRunningCall } = await import('../../packages/server/src/platform/call-control');
  const { home } = setup();
  const lock = serverLock(home);
  let supported = false;
  const respond = lock.handler(() =>
    Promise.resolve(
      supported ? Response.json({ ended: 'invalid' }) : new Response(null, { status: 404 }),
    ),
  );
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => respond(request),
  });
  try {
    lock.publish(peer.url.toString());
    const unsupported = await endRunningCall(home, undefined).catch((error: unknown) => error);
    expect(String(unsupported)).toContain('HTTP 404');
    supported = true;
    const malformed = await endRunningCall(home, undefined).catch((error: unknown) => error);
    expect(String(malformed)).toContain('Invalid response from the local server');
  } finally {
    await peer.stop(true);
    lock.release();
    rmSync(home, { recursive: true, force: true });
  }
});
