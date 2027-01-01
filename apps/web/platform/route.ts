import { historyLayers, type CloseLayer } from './layers';
import { coversWorkingView } from './paths';

type Layers = ReturnType<typeof historyLayers>;

/** The address of the current view. Changing it never reloads the page, so a call keeps running. */
export interface Route {
  path: () => string;
  search: () => string;
  navigate: (url: string) => void;
  go: (path: string) => void;
  replace: (path: string) => void;
  /** Returns to the previous view of this app, or shows the fallback when there is none. */
  back: (fallback: string) => void;
  /** Leaves settings for the working view that was shown last. */
  home: () => void;
  /**
   * Shows a working view, a conversation or the start view, at its own address.
   * Inside settings only the remembered view changes; the address stays.
   */
  view: (path: string, mode?: 'push' | 'replace', data?: unknown) => void;
  /** What the current entry stored with its working view. */
  data: () => unknown;
  /**
   * Gives what was opened above the view its own history entry, so Back closes it; returns how
   * to remove it. Without an entry it only closes along when Back is used.
   */
  layer: (close: CloseLayer, entry?: boolean) => () => void;
  /** The full link to a path of this app. */
  link: (path: string) => string;
  watch: (changed: () => void) => () => void;
}

interface Entry {
  /** How many settings views were opened since the working view; absent after a direct visit. */
  ovh?: number;
  /** Whether that working view is an entry of this app's history. */
  home?: boolean;
  /** The working view that settings were opened from. */
  from?: string;
  data?: unknown;
}

const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The writes that depend on what lies above the view. The entry of a layer that is closing
 * becomes the new view, so no empty step remains.
 */
function historyWrites(view: Window, layers: Layers, changed: () => void) {
  const entry = () => (view.history.state as Entry | null) ?? {};
  const go = (path: string) => {
    if (layers.busy()) return layers.below(() => go(path));
    const { ovh = 0, home, from } = entry();
    const here = view.location.pathname;
    const working = !coversWorkingView(here);
    const state: Entry = ovh
      ? {
          ovh: ovh + 1,
          ...(home === undefined ? {} : { home }),
          ...(from === undefined ? {} : { from }),
        }
      : { ovh: 1, home: working, ...(working ? { from: here } : {}) };
    if (layers.depth()) view.history.replaceState(state, '', path);
    else view.history.pushState(state, '', path);
    changed();
  };
  const show = (path: string, mode: 'push' | 'replace', data?: unknown) => {
    const state: Entry = { ovh: 0, ...(data === undefined ? {} : { data }) };
    // The same view again is one entry; another target in it, such as a second search hit, is new.
    const same = view.location.pathname === path && sameData(entry().data, data);
    const covered = layers.depth() > 0;
    // Under a layer the same view needs no write: the entry leaves together with its layer.
    if (covered && same) return changed();
    if (covered && mode === 'replace') return layers.below(() => show(path, mode, data));
    if (covered || same || mode === 'replace') view.history.replaceState(state, '', path);
    else view.history.pushState(state, '', path);
    changed();
  };
  const replace = (path: string) =>
    layers.below(() => {
      view.history.replaceState(view.history.state, '', path);
      changed();
    });
  return { go, show, replace };
}

export function browserRoute(view: Window): Route {
  const watchers = new Set<() => void>();
  const layers = historyLayers(view);
  const entry = () => (view.history.state as Entry | null) ?? {};
  const working = (path: string) => !coversWorkingView(path);
  // The working view shown last, so leaving settings has one clear place to go.
  let remembered: { path: string; data?: unknown } | undefined;
  // After a reload inside settings the entry still knows where it was opened from.
  const last = () =>
    remembered?.path ??
    (working(view.location.pathname) ? view.location.pathname : (entry().from ?? '/'));
  const remember = (path: string, data?: unknown) => {
    remembered = data === undefined ? { path } : { path, data };
  };
  const changed = () => {
    if (working(view.location.pathname)) remember(view.location.pathname, entry().data);
    watchers.forEach((watcher) => watcher());
    layers.schedule();
  };
  const popped = () => {
    if (!layers.popped()) return;
    if (working(view.location.pathname)) remember(view.location.pathname, entry().data);
    watchers.forEach((watcher) => watcher());
  };
  const { go, show, replace } = historyWrites(view, layers, changed);
  return {
    path: () => view.location.pathname,
    search: () => view.location.search,
    navigate: (url) => view.location.assign(url),
    go,
    replace,
    back(fallback) {
      if (entry().ovh) view.history.back();
      else replace(fallback);
    },
    home() {
      const { ovh, home, from } = entry();
      if (ovh && home && from === last()) view.history.go(-ovh - layers.depth());
      else {
        const data = remembered?.data;
        const path = last();
        layers.below(() => {
          const state: Entry = { ovh: 0, ...(data === undefined ? {} : { data }) };
          view.history.replaceState(state, '', path);
          changed();
        });
      }
    },
    view(path, mode = 'push', data) {
      remember(path, data);
      if (!working(view.location.pathname)) return;
      if (layers.busy()) layers.below(() => show(path, mode, data));
      else show(path, mode, data);
    },
    data: () => entry().data,
    layer: (close, own = true) => layers.add(close, own),
    link: (path) => new URL(path, view.location.origin).href,
    watch(watcher) {
      if (!watchers.size) {
        view.addEventListener('popstate', popped);
        // A reload can leave the page on the entry of a layer that is gone.
        layers.schedule();
      }
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
        if (!watchers.size) view.removeEventListener('popstate', popped);
      };
    },
  };
}
