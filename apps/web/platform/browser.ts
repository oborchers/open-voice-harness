import { microphoneMeter, type MicrophoneMeter } from './microphone-meter';

export interface SoundPreview {
  play(): Promise<void>;
  stop(): void;
}
export type SetupProgress = 'microphone' | 'call';
const setupProgressKey = 'ovh.setup-progress';

/** The address of the current view. Changing it never reloads the page, so a call keeps running. */
export interface Route {
  path: () => string;
  go: (path: string) => void;
  replace: (path: string) => void;
  /** Returns to the previous view of this app, or shows the fallback when there is none. */
  back: (fallback: string) => void;
  watch: (changed: () => void) => () => void;
}

function browserRoute(view: Window): Route {
  const watchers = new Set<() => void>();
  const changed = () => watchers.forEach((watcher) => watcher());
  const replace = (path: string) => {
    view.history.replaceState(view.history.state, '', path);
    changed();
  };
  return {
    path: () => view.location.pathname,
    go(path) {
      view.history.pushState({ ovh: true }, '', path);
      changed();
    },
    replace,
    back(fallback) {
      if ((view.history.state as { ovh?: boolean } | null)?.ovh) view.history.back();
      else replace(fallback);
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
  readSetupProgress(): SetupProgress | undefined;
  writeSetupProgress(step?: SetupProgress): void;
  sound(path: string, ended: () => void): SoundPreview;
  stored(key: string): string | undefined;
  store(key: string, value: string): void;
  matches(query: string): boolean;
  watch(query: string, changed: () => void): () => void;
  theme(dark: boolean): void;
  onPageHide(work: () => void): () => void;
  every(milliseconds: number, work: () => void): () => void;
  /** A local address for showing a file before it is uploaded. */
  preview(file: Blob): { url: string; release: () => void };
  uuid(): string;
  /** Rejects when the browser does not allow writing to the clipboard. */
  copy(text: string): Promise<void>;
}
export const narrowQuery = '(max-width: 760px)';
export const touchQuery = '(pointer: coarse)';
export const darkQuery = '(prefers-color-scheme: dark)';

export function browserEnv(view: Window = window): BrowserEnv {
  return {
    route: browserRoute(view),
    copy: async (text) => view.navigator.clipboard.writeText(text),
    microphoneMeter,
    readSetupProgress() {
      try {
        const step = view.sessionStorage.getItem(setupProgressKey);
        if (step === 'microphone' || step === 'call') return step;
      } catch {
        // Setup still works for the current page when browser storage is unavailable.
      }
    },
    writeSetupProgress(step) {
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
    stored(key) {
      try {
        return view.localStorage.getItem(key) ?? undefined;
      } catch {
        return undefined;
      }
    },
    store(key, value) {
      try {
        view.localStorage.setItem(key, value);
      } catch {
        // Private browsing may refuse storage. The choice then lasts for this page.
      }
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
    every(milliseconds, work) {
      const timer = view.setInterval(work, milliseconds);
      return () => view.clearInterval(timer);
    },
    onPageHide(work) {
      const leaving = (event: PageTransitionEvent) => {
        if (!event.persisted) work();
      };
      view.addEventListener('pagehide', leaving);
      return () => view.removeEventListener('pagehide', leaving);
    },
  };
}
