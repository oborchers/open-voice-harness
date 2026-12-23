import { monotonicFactory } from 'ulid';
import { createHash, randomBytes } from 'node:crypto';
import {
  readFileSync,
  realpathSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  linkSync,
  unlinkSync,
  readdirSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { resolve, dirname, isAbsolute } from 'node:path';
import { parse, stringify } from 'smol-toml';
import type { Clock, Digest, Identity } from '@ovh/core/contracts';

const ulid = monotonicFactory();
export const identity: Identity = { next: (prefix) => `${prefix}_${ulid()}` };
export const clock: Clock = { now: () => new Date().toISOString() };
export function yieldToRuntime(): Promise<void> {
  return new Promise((resume) => setImmediate(resume));
}
export const digest: Digest = { hash: (text) => createHash('sha256').update(text).digest('hex') };
export function bytesHash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}
export function folder(path: string): string {
  return realpathSync(path);
}
export function absolute(path: string, base: string): string {
  return path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(base, path);
}
export function absoluteSkillDirectory(path: string): string | undefined {
  if (path.includes('\0')) return;
  if (path === '~' || path.startsWith('~/')) return absolute(path === '~' ? '~/' : path, '.');
  if (isAbsolute(path)) return resolve(path);
}
export function globalFolder(): string {
  return resolve(homedir(), '.ovh');
}
export function readLayer(path: string): unknown {
  return existsSync(path) ? parse(readFileSync(path, 'utf8')) : undefined;
}

/** Some preferences need to distinguish a missing file from an unreadable one. */
export function readLayerStrict(path: string): unknown {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw error;
  }
}
export function findProgram(name: string): boolean {
  return Bun.which(name) !== null;
}
export function writeLayer(path: string, value: object, comment = ''): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(temp, comment + stringify(value), { mode: 0o600 });
  renameSync(temp, path);
}
export function createLayer(path: string, value: object): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(temp, stringify(value), { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, path);
  } finally {
    unlinkSync(temp);
  }
}

export function archiveLayer(path: string): string {
  const archive = `${path}.${randomBytes(8).toString('hex')}.saved`;
  renameSync(path, archive);
  return archive;
}

export function profileDirectories(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        existsSync(`${root}/${entry.name}/profile.toml`),
    )
    .map(({ name }) => name);
}

export function environment(name: string): string | undefined {
  return process.env[name];
}

const tokenWatches = new Set<{ valid: () => boolean; expire: () => void }>();
let tokenTimer: ReturnType<typeof setInterval> | undefined;

function checkTokenWatches(): void {
  for (const watch of tokenWatches) {
    if (!watch.valid()) watch.expire();
  }
}

export function watchToken(valid: () => boolean, expired: () => void): () => void {
  if (!valid()) {
    expired();
    return () => {};
  }
  const watch = {
    valid,
    expire: () => {
      remove();
      expired();
    },
  };
  const remove = () => {
    tokenWatches.delete(watch);
    if (tokenWatches.size === 0 && tokenTimer !== undefined) {
      clearInterval(tokenTimer);
      tokenTimer = undefined;
    }
  };
  tokenWatches.add(watch);
  if (!tokenTimer) {
    tokenTimer = setInterval(checkTokenWatches, 100);
    tokenTimer.unref();
  }
  return remove;
}
