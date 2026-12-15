import { microphoneMeter, type MicrophoneMeter } from './microphone-meter';
import { microphoneDevices, microphoneKey } from './microphones';
import { deviceEnvironment } from './device';
import { audioOutputKey, audioOutputs, localOutputTest } from './audio-output';

export interface SoundPreview {
  play(): Promise<void>;
  stop(): void;
}
export type SetupProgress = 'microphone' | 'call' | 'agents';
const setupProgressKey = 'ovh.setup-progress';

/** The address of the current view. Changing it never reloads the page, so a call keeps running. */
interface Route {
  path: () => string;
  search: () => string;
  navigate: (url: string) => void;
  go: (path: string) => void;
  replace: (path: string) => void;
  /** Returns to the previous view of this app, or shows the fallback when there is none. */
  back: (fallback: string) => void;
  /** Returns to the start view, past every view opened since. */
  home: () => void;
  watch: (changed: () => void) => () => void;
}

function browserRoute(view: Window): Route {
  const watchers = new Set<() => void>();
  const changed = () => watchers.forEach((watcher) => watcher());
  // How far this entry is from the start view; absent after a direct visit elsewhere.
  const depth = () => (view.history.state as { ovh?: number; home?: boolean } | null) ?? {};
  const replace = (path: string) => {
    view.history.replaceState(view.history.state, '', path);
    changed();
  };
  return {
    path: () => view.location.pathname,
    search: () => view.location.search,
    navigate: (url) => view.location.assign(url),
    go(path) {
      const { ovh = 0, home } = depth();
      const fromHome = ovh ? home : view.location.pathname === '/';
      view.history.pushState({ ovh: ovh + 1, home: fromHome }, '', path);
      changed();
    },
    replace,
    back(fallback) {
      if (depth().ovh) view.history.back();
      else replace(fallback);
    },
    home() {
      const { ovh, home } = depth();
      if (ovh && home) view.history.go(-ovh);
      else replace('/');
    },
    watch(watcher) {
      watchers.add(watcher);
      view.addEventListener('popstate', watcher);
      return () => {
        watchers.delete(watcher);
        view.removeEventListener('popstate', watcher);
      };
    },
  };
}

/** Small browser facts the interface needs, kept behind one injectable surface. */
export interface BrowserEnv {
  route: Route;
  microphoneMeter(signal: AbortSignal): Promise<MicrophoneMeter>;
  microphones: ReturnType<typeof microphoneDevices>;
  outputs: ReturnType<typeof audioOutputs>;
  testOutput(signal: AbortSignal, routed: (sink: string) => void): Promise<void>;
  readSetupProgress(): SetupProgress | undefined;
  writeSetupProgress(step?: SetupProgress): void;
  sound(path: string, ended: () => void): SoundPreview;
  stored(key: string): string | undefined;
  store(key: string, value: string): void;
  matches(query: string): boolean;
  watch(query: string, changed: () => void): () => void;
  theme(dark: boolean): void;
  onPageHide(work: () => void, includeCached?: boolean): () => void;
  pageVisible(): boolean;
  watchPage(work: () => void): () => void;
  every(this: void, milliseconds: number, work: () => void): () => void;
  /** Runs the work once, after what is already queued. */
  later: (work: () => void, milliseconds?: number) => () => void;
  /** A local address for showing a file before it is uploaded. */
  preview(file: Blob): { url: string; release: () => void };
  uuid(): string;
  /** Rejects when the browser does not allow writing to the clipboard. */
  copy(text: string): Promise<void>;
  download(file: Blob, name: string): void;
}
export const narrowQuery = '(max-width: 760px)';
export const touchQuery = '(pointer: coarse)';
export const darkQuery = '(prefers-color-scheme: dark)';

function downloadFile(view: Window, file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = view.document.createElement('a');
  link.href = url;
  link.download = name;
  view.document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Give the browser time to consume the URL after the click.
    view.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

function pageVisibility(view: Window): Pick<BrowserEnv, 'pageVisible' | 'watchPage'> {
  return {
    pageVisible: () => view.document.visibilityState === 'visible',
    watchPage(work) {
      view.document.addEventListener('visibilitychange', work);
      view.addEventListener('pageshow', work);
      view.addEventListener('online', work);
      view.addEventListener('offline', work);
      return () => {
        view.document.removeEventListener('visibilitychange', work);
        view.removeEventListener('pageshow', work);
        view.removeEventListener('online', work);
        view.removeEventListener('offline', work);
      };
    },
  };
}

function browserStorage(view: Window): Pick<BrowserEnv, 'stored' | 'store'> {
  const local = new Map<string, string>();
  return {
    stored(key) {
      if (local.has(key)) return local.get(key);
      try {
        return view.localStorage.getItem(key) ?? undefined;
      } catch {
        return undefined;
      }
    },
    store(key, value) {
      try {
        view.localStorage.setItem(key, value);
        local.delete(key);
      } catch {
        // Private browsing may refuse storage. The choice then lasts for this page.
        local.set(key, value);
      }
    },
  };
}

export function browserEnv(view: Window = window): BrowserEnv {
  const storage = browserStorage(view);
  const outputs = audioOutputs(view.navigator);
  return {
    route: browserRoute(view),
    ...pageVisibility(view),
    ...storage,
    copy: async (text) => view.navigator.clipboard.writeText(text),
    download: (file, name) => downloadFile(view, file, name),
    microphoneMeter: (signal) =>
      microphoneMeter(signal, deviceEnvironment, storage.stored(microphoneKey)),
    outputs,
    testOutput: (signal, routed) =>
      localOutputTest(
        deviceEnvironment.context(),
        (outputs.supported() && storage.stored(audioOutputKey)) || '',
        signal,
        routed,
      ),
    microphones: microphoneDevices(view.navigator),
    readSetupProgress() {
      let step = storage.stored(setupProgressKey);
      try {
        step ??= view.sessionStorage.getItem(setupProgressKey) ?? undefined;
      } catch {
        // Earlier versions stored progress in the tab.
      }
      if (step === 'microphone' || step === 'call' || step === 'agents') return step;
    },
    writeSetupProgress(step) {
      storage.store(setupProgressKey, step ?? 'done');
      try {
        if (step) view.sessionStorage.setItem(setupProgressKey, step);
        else view.sessionStorage.removeItem(setupProgressKey);
      } catch {
        // Setup still works for the current page when browser storage is unavailable.
      }
    },
    sound(path, ended) {
      const audio = view.document.createElement('audio');
      audio.src = path;
      audio.onended = ended;
      return {
        play: () => audio.play(),
        stop() {
          audio.onended = null;
          audio.pause();
          audio.currentTime = 0;
        },
      };
    },
    matches: (query) => view.matchMedia(query).matches,
    watch(query, changed) {
      const media = view.matchMedia(query);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    theme(dark) {
      view.document.documentElement.dataset['theme'] = dark ? 'dark' : 'light';
    },
    preview(file) {
      const url = URL.createObjectURL(file);
      return { url, release: () => URL.revokeObjectURL(url) };
    },
    uuid: () => crypto.randomUUID(),
    later(work, milliseconds) {
      const timer = view.setTimeout(work, milliseconds);
      return () => view.clearTimeout(timer);
    },
    every(milliseconds, work) {
      const timer = view.setInterval(work, milliseconds);
      return () => view.clearInterval(timer);
    },
    onPageHide(work, includeCached) {
      const leaving = (event: PageTransitionEvent) => {
        if (includeCached || !event.persisted) work();
      };
      view.addEventListener('pagehide', leaving);
      return () => view.removeEventListener('pagehide', leaving);
    },
  };
}
