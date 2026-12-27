import type { BrowserEnv } from '../platform/browser';

/** The requests to be taken to a passage that this browser has followed, the last ones only. */
const key = 'ovh.places';
const kept = 20;

function followed(env: BrowserEnv): string[] {
  try {
    const stored: unknown = JSON.parse(env.stored(key) ?? '[]');
    return Array.isArray(stored) ? stored.map(String) : [];
  } catch {
    return [];
  }
}

export function hasFollowed(env: BrowserEnv, id: string, time: string): boolean {
  return followed(env).includes(`${id} ${time}`);
}

export function follow(env: BrowserEnv, id: string, time: string): void {
  if (hasFollowed(env, id, time)) return;
  env.store(key, JSON.stringify([...followed(env), `${id} ${time}`].slice(-kept)));
}
