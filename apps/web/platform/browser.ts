export interface SoundPreview {
  play(): Promise<void>;
  stop(): void;
}

/** Small browser facts the interface needs, kept behind one injectable surface. */
export interface BrowserEnv {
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
}
export const narrowQuery = '(max-width: 760px)';
export const touchQuery = '(pointer: coarse)';
export const darkQuery = '(prefers-color-scheme: dark)';

export function browserEnv(view: Window = window): BrowserEnv {
  return {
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
