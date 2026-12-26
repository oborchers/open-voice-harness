import type {
  Scheduler,
  UpdateCheckPreference,
  UpdateNotice,
  UpdateSettings,
} from '@ovh/core/contracts';
import { installationUpdate } from './installation-update';
import { scheduler } from './provider';
import { releaseRecord } from './release-record';
import { readLayer, writeLayer } from './runtime';

const latestUrl = 'https://api.github.com/repos/oborchers/open-voice-harness/releases/latest';
const notesUrl = 'https://github.com/oborchers/open-voice-harness/releases/tag/v';
/** The installer of the last release that upgrades databases below the schema baseline. */
export const baselineInstallerUrl =
  'https://github.com/oborchers/open-voice-harness/releases/download/v0.14.0/ovh-installer.sh';
const refreshMs = 60 * 60 * 1000;
const dailyMs = 24 * refreshMs;
const releaseTag = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[.\w-]+)?(?:\+[.\w-]+)?$/;

export type ReleaseFetch = (url: string, init: RequestInit) => Promise<Response>;
type Result = Pick<UpdateSettings, 'status' | 'availableVersion'>;

/** The version of the latest release, or nothing when GitHub did not say. */
async function latestRelease(
  request: ReleaseFetch,
  signal: AbortSignal,
): Promise<string | undefined> {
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
      return;
    }
    const release: unknown = await response.json();
    const tag = release && typeof release === 'object' && 'tag_name' in release && release.tag_name;
    if (typeof tag === 'string' && releaseTag.test(tag)) return tag.replace(/^v/, '');
  } catch {
    // Offline is an expected state.
  }
  return;
}

const isNewer = (latest: string, running: string) => Bun.semver.order(latest, running) > 0;

function compare(latest: string | undefined, running: string): Result {
  if (!latest) return { status: 'unavailable' };
  return isNewer(latest, running)
    ? { status: 'available', availableVersion: latest }
    : { status: 'current' };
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

export interface ReleasePorts {
  request?: ReleaseFetch | undefined;
  /** Monotonic time, for the reuse of an answer. */
  now?: () => number;
  /** Calendar time, which the record keeps across restarts. */
  wall?: () => number;
  timer?: Scheduler;
  changed?: () => void;
}

/** One lookup at a time. Its answer is reused for an hour. */
function releaseLookup(home: string, runningVersion: string, ports: ReleasePorts) {
  const { request = fetch, now = () => performance.now(), wall = Date.now } = ports;
  const seen = releaseRecord(home);
  let result: Result = { status: 'checking' };
  let refreshAt = 0;
  let pending: AbortController | undefined;

  function check() {
    const abort = new AbortController();
    pending = abort;
    result = { status: 'checking' };
    const latest = seen.get()?.latest;
    // Recorded before the request, so a restart during it does not ask again.
    seen.set({ checkedAt: wall(), ...(latest ? { latest } : {}) });
    void latestRelease(request, abort.signal).then((found) => {
      if (pending !== abort) return;
      if (found) seen.set({ checkedAt: wall(), latest: found });
      result = compare(found, runningVersion);
      refreshAt = now() + refreshMs;
      pending = undefined;
      // An open start page reads the notice again without anyone asking GitHub twice.
      if (found && found !== latest && isNewer(found, runningVersion)) ports.changed?.();
    });
  }

  return {
    latest: () => seen.get()?.latest,
    current(): Result {
      if (!pending && now() >= refreshAt) check();
      return result;
    },
    /** For the check nobody asked for: at most once a day. */
    checkDaily() {
      const last = seen.get()?.checkedAt;
      if (!pending && (last === undefined || Math.abs(wall() - last) >= dailyMs)) check();
    },
    cancel() {
      pending?.abort();
      pending = undefined;
      refreshAt = 0;
    },
  };
}

/** One cache and preference per server, independent of conversations and profile reloads. */
export function releaseSettings(home: string, runningVersion: string, ports: ReleasePorts = {}) {
  const { timer = scheduler, changed = () => {} } = ports;
  const path = `${home}/state/update-check.toml`;
  // Capture the running installation before an installer can replace its launcher.
  const { instructions, command } = installationUpdate();
  const lookup = releaseLookup(home, runningVersion, ports);
  let enabled = isEnabled(path);
  let watching = false;
  let cancelTick: (() => void) | undefined;

  // Looks every hour, so that a computer that slept does not wait another full day.
  function tick() {
    lookup.checkDaily();
    cancelTick = timer.after(refreshMs, tick);
  }

  function watch() {
    watching = true;
    cancelTick?.();
    if (enabled) cancelTick = timer.after(0, tick);
  }

  function close() {
    cancelTick?.();
    lookup.cancel();
  }

  /** What is already known. Reading it contacts nothing. */
  function notice(): UpdateNotice {
    const latest = lookup.latest();
    if (!enabled || !latest || !isNewer(latest, runningVersion)) return {};
    return {
      availableVersion: latest,
      releaseNotesUrl: `${notesUrl}${latest}`,
      ...(command ? { command } : {}),
    };
  }

  function get(): UpdateSettings {
    if (!enabled) return { enabled, runningVersion, status: 'disabled' };
    const result = lookup.current();
    return {
      enabled,
      runningVersion,
      ...result,
      ...(result.status === 'available' ? { instructions } : {}),
    };
  }

  return {
    get,
    /** Checks in the background from now on. Never waits and never reports a failure. */
    watch,
    notice,
    set(preference: UpdateCheckPreference): UpdateSettings {
      if (enabled !== preference.enabled) {
        writeLayer(path, preference);
        enabled = preference.enabled;
        close();
        changed();
        // The answer below asks at once; the daily look resumes behind it.
        const answer = get();
        if (watching) watch();
        return answer;
      }
      return get();
    },
    close,
  };
}
