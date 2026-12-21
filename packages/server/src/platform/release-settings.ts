import type { UpdateCheckPreference, UpdateSettings } from '@ovh/core/contracts';
import { installationUpdateAdvice } from './installation-update';
import { readLayer, writeLayer } from './runtime';

const latestUrl = 'https://api.github.com/repos/oborchers/open-voice-harness/releases/latest';
const refreshMs = 60 * 60 * 1000;
const releaseTag = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[.\w-]+)?(?:\+[.\w-]+)?$/;

export type ReleaseFetch = (url: string, init: RequestInit) => Promise<Response>;
type Result = Pick<UpdateSettings, 'status' | 'availableVersion'>;

async function checkRelease(
  request: ReleaseFetch,
  running: string,
  signal: AbortSignal,
): Promise<Result> {
  try {
    const response = await request(latestUrl, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: 'unavailable' };
    }
    const release: unknown = await response.json();
    const tag = release && typeof release === 'object' && 'tag_name' in release && release.tag_name;
    if (typeof tag !== 'string' || !releaseTag.test(tag)) return { status: 'unavailable' };
    const availableVersion = tag.replace(/^v/, '');
    return Bun.semver.order(availableVersion, running) > 0
      ? { status: 'available', availableVersion }
      : { status: 'current' };
  } catch {
    return { status: 'unavailable' };
  }
}

function isEnabled(path: string): boolean {
  try {
    const saved = readLayer(path);
    if (saved === undefined) return true;
    return !!saved && typeof saved === 'object' && 'enabled' in saved && saved.enabled === true;
  } catch {
    // An unreadable preference may contain an opt-out.
    return false;
  }
}

/** One cache and preference per server, independent of conversations and profile reloads. */
export function releaseSettings(
  home: string,
  runningVersion: string,
  request: ReleaseFetch = fetch,
  now = () => performance.now(),
  changed: () => void = () => {},
) {
  const path = `${home}/state/update-check.toml`;
  // Capture the running installation before an installer can replace its launcher.
  const instructions = installationUpdateAdvice();
  let enabled = isEnabled(path);
  let result: Result = { status: 'checking' };
  let refreshAt = 0;
  let pending: AbortController | undefined;

  function close() {
    pending?.abort();
    pending = undefined;
  }

  function get(): UpdateSettings {
    if (!enabled) return { enabled, runningVersion, status: 'disabled' };
    if (!pending && now() >= refreshAt) {
      const check = new AbortController();
      pending = check;
      result = { status: 'checking' };
      void checkRelease(request, runningVersion, check.signal).then((next) => {
        if (pending !== check) return;
        result = next;
        refreshAt = now() + refreshMs;
        pending = undefined;
      });
    }
    return {
      enabled,
      runningVersion,
      ...result,
      ...(result.status === 'available' ? { instructions } : {}),
    };
  }

  return {
    get,
    set(preference: UpdateCheckPreference): UpdateSettings {
      if (enabled !== preference.enabled) {
        writeLayer(path, preference);
        enabled = preference.enabled;
        close();
        refreshAt = 0;
        changed();
      }
      return get();
    },
    close,
  };
}
