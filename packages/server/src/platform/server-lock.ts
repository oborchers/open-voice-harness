import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { runtimeErrorClass } from '@ovh/core/contracts';
import { logRuntimeFailure } from './process-diagnostics';

interface Owner {
  pid: number;
  id: string;
  url?: string;
  port?: number;
  apiUrl?: string;
}
const locks = new Map<string, () => void>();
process.once('exit', () => {
  for (const release of locks.values()) release();
});
function read(path: string): Owner | undefined {
  try {
    return JSON.parse(fs.readFileSync(path, 'utf8')) as Owner;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
export class ServerRunning extends Error {
  constructor(
    readonly path: string,
    readonly owner: Owner,
  ) {
    super(
      `OVH server already running for this home (PID ${owner.pid})${owner.url ? `: ${owner.url}` : '; startup in progress'}`,
    );
  }
}
function remove(path: string, id: string): void {
  if (read(path)?.id !== id) return;
  const tombstone = `${path}.${randomUUID()}.removed`;
  try {
    fs.renameSync(path, tombstone);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    if (read(tombstone)?.id !== id) fs.linkSync(tombstone, path);
  } finally {
    fs.unlinkSync(tombstone);
  }
}
export function serverLock(home: string) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  home = fs.realpathSync(home);
  const path = join(home, 'server.lock');
  const owner: Owner = { pid: process.pid, id: randomUUID() };
  const candidate = join(home, `.server-${owner.id}.tmp`);
  fs.writeFileSync(candidate, JSON.stringify(owner), { mode: 0o600 });
  try {
    claim(path, candidate);
  } finally {
    fs.unlinkSync(candidate);
  }
  const release = () => {
    remove(path, owner.id);
    locks.delete(owner.id);
  };
  locks.set(owner.id, release);
  return {
    home,
    release,
    publish(url: string, apiUrl?: string) {
      owner.url = url;
      owner.port = Number(new URL(url).port);
      if (apiUrl) owner.apiUrl = apiUrl;
      fs.writeFileSync(candidate, JSON.stringify(owner), { mode: 0o600 });
      fs.renameSync(candidate, path);
    },
    handler(next: (request: Request, peer?: string) => Promise<Response>) {
      return (request: Request, peer?: string) =>
        new URL(request.url).pathname === `/_ovh/instance/${owner.id}`
          ? Promise.resolve(new Response(owner.id))
          : next(request, peer);
    },
  };
}
function claim(path: string, candidate: string): void {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      fs.linkSync(candidate, path);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const current = read(path);
    if (!current) continue;
    if (alive(current.pid)) throw new ServerRunning(path, current);
    remove(path, current.id);
  }
  throw new Error('OVH server lock changed repeatedly; retry startup');
}
/** Only CLI startup recovers a live, reused PID. Library startup stays synchronous. */
export async function recoverServer(error: ServerRunning): Promise<boolean> {
  const { owner, path } = error;
  if (!owner.url || !owner.port) return false;
  const url = new URL(owner.url);
  const hosts = probeHosts(url.hostname);
  if (!hosts.length) return false;
  const results = await Promise.all(
    hosts.map(async (host) => {
      url.hostname = host;
      return staleProbe(new URL(`/_ovh/instance/${owner.id}`, url), owner.id);
    }),
  );
  if (!results.every(Boolean)) return false;
  if (read(path)?.id !== owner.id) return true;
  remove(path, owner.id);
  return true;
}
function probeHosts(host: string): string[] {
  if (host === 'localhost') return ['127.0.0.1', '[::1]'];
  if (host === '0.0.0.0' || host === '127.0.0.1') return ['127.0.0.1'];
  if (host === '[::]' || host === '[::1]') return ['[::1]'];
  return [];
}

/** Match the selected listener to the active owner without changing its lock. */
export async function runningServer(
  home: string,
  browser: { host: string; port: number },
): Promise<Owner | undefined> {
  try {
    const owner = read(join(home, 'server.lock'));
    if (!owner?.url || !alive(owner.pid)) return;
    const url = new URL(owner.url);
    const host =
      browser.host.includes(':') && !browser.host.startsWith('[')
        ? `[${browser.host}]`
        : browser.host;
    if (
      url.protocol !== 'http:' ||
      url.hostname !== host ||
      (browser.port && browser.port !== owner.port)
    )
      return;
    const hosts = probeHosts(url.hostname);
    const results = await Promise.allSettled(
      (hosts.length ? hosts : [host]).map((address) => {
        const instance = new URL(`/_ovh/instance/${encodeURIComponent(owner.id)}`, url);
        instance.hostname = address;
        return sameInstance(instance, owner.id);
      }),
    );
    if (results.some((result) => result.status === 'fulfilled' && result.value)) return owner;
  } catch (error) {
    logRuntimeFailure({
      category: 'internal',
      location: 'server.lock_probe',
      errorClass: runtimeErrorClass(error),
    });
  }
}

/** Use the verified loopback endpoint published by this home's running server. */
export async function runningLocalControl(home: string): Promise<URL | undefined> {
  const owner = read(join(home, 'server.lock'));
  const address = owner?.apiUrl ?? owner?.url;
  if (!owner || !address || !alive(owner.pid)) return;
  const url = new URL(address);
  if (url.protocol !== 'http:') return;
  const hosts = probeHosts(url.hostname);
  const candidates = await Promise.allSettled(
    hosts.map(async (host) => {
      const local = new URL(url);
      local.hostname = host;
      const instance = new URL(`/_ovh/instance/${encodeURIComponent(owner.id)}`, local);
      return (await sameInstance(instance, owner.id)) ? local : undefined;
    }),
  );
  for (const candidate of candidates)
    if (candidate.status === 'fulfilled' && candidate.value) return candidate.value;
}

async function sameInstance(url: URL, id: string): Promise<boolean> {
  const result = await fetch(url, {
    signal: AbortSignal.timeout(1000),
    redirect: 'error',
    proxy: false,
  });
  return result.ok && (await result.text()) === id;
}

async function staleProbe(url: URL, id: string): Promise<boolean> {
  try {
    return !(await sameInstance(url, id));
  } catch (error) {
    // A timeout or another transport failure cannot disprove ownership.
    return (error as NodeJS.ErrnoException).code === 'ECONNREFUSED';
  }
}
