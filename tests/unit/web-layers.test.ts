import { expect, test } from 'bun:test';
import { browserEnv } from '../../apps/web/platform/browser';

const a = '/c/conv_00000000000000000000000001';
const b = '/c/conv_00000000000000000000000002';
const c = '/c/conv_00000000000000000000000003';

/** A history that steps later, as a browser does, with timers that run when the test says so. */
function historyWindow(start = a, state: unknown = null) {
  const entries: { path: string; state: unknown }[] = [{ path: start, state }];
  let index = 0;
  const popped = new Set<() => void>();
  const later: (() => void)[] = [];
  const steps: number[] = [];
  const view = {
    location: {
      search: '',
      origin: 'https://ovh.example',
      get pathname() {
        return entries[index]!.path;
      },
    },
    history: {
      get state() {
        return entries[index]!.state;
      },
      pushState(next: unknown, _title: string, path?: string) {
        entries.splice(index + 1, entries.length, {
          path: path ?? entries[index]!.path,
          state: next,
        });
        index++;
      },
      replaceState(next: unknown, _title: string, path: string) {
        entries[index] = { path, state: next };
      },
      back: () => void steps.push(-1),
      go: (delta: number) => void steps.push(delta),
    },
    setTimeout: (work: () => void) => later.push(work),
    addEventListener: (_name: string, work: () => void) => popped.add(work),
    removeEventListener: (_name: string, work: () => void) => popped.delete(work),
  };
  const move = (delta: number) => {
    index += delta;
    popped.forEach((work) => work());
  };
  const route = browserEnv(view as unknown as Window).route;
  const seen: string[] = [];
  const unwatch = route.watch(() => seen.push(route.path()));
  return {
    route,
    view,
    seen,
    unwatch,
    listening: () => popped.size,
    /** Lets timers and pending steps through history happen. */
    settle() {
      while (later.length || steps.length) {
        later.splice(0).forEach((work) => work());
        const delta = steps.shift();
        if (delta !== undefined) move(delta);
      }
    },
    /** Runs the timers only, so a step through history stays under way. */
    tick: () => later.splice(0).forEach((work) => work()),
    /** The user's Back or Forward. */
    user(delta: number) {
      move(delta);
      this.settle();
    },
    paths: () => entries.map((entry) => entry.path),
    index: () => index,
  };
}

/** A conversation with one before it, and layers that say when they were closed. */
function conversation() {
  const window = historyWindow();
  window.route.view(b);
  const closed: string[] = [];
  const open = (name: string, stays = () => false) => {
    const remove = window.route.layer(() => {
      if (stays()) return false;
      closed.push(name);
      remove();
      return true;
    });
    return remove;
  };
  return { ...window, window, closed, open };
}

test('Back closes the top layer only, and a menu closes along without an entry', () => {
  const f = conversation();
  f.open('drawer');
  f.open('dialog');
  let menus = 0;
  const removeMenu = f.route.layer(() => void menus++, false);
  expect(f.paths()).toEqual([a, b, b, b]);
  f.window.user(-1);
  expect([f.closed, menus, f.index(), f.route.path()]).toEqual([['dialog'], 1, 2, b]);
  removeMenu();
  f.window.user(-1);
  expect([f.closed, menus, f.index()]).toEqual([['dialog', 'drawer'], 1, 1]);
  // Forward lands on an entry without a layer and is taken back.
  f.window.user(1);
  expect([f.closed.length, f.index()]).toEqual([2, 1]);
  f.window.user(-1);
  expect(f.route.path()).toBe(a);
});

test('a layer closed by its own control gives its entry back, and a replacement reuses it', () => {
  const f = conversation();
  const remove = f.open('drawer');
  remove();
  remove();
  f.settle();
  expect(f.index()).toBe(1);
  const first = f.open('inbox');
  first();
  f.open('tasks');
  f.settle();
  expect([f.paths().length, f.index()]).toEqual([3, 2]);
});

test('a layer that has to stay keeps its entry', () => {
  const f = conversation();
  f.open('saving', () => true);
  f.window.user(-1);
  expect([f.closed, f.index(), f.route.path()]).toEqual([[], 2, b]);
});

test('another view chosen under a layer takes the place of its entry', () => {
  const f = conversation();
  const remove = f.open('drawer');
  f.route.view(c);
  remove();
  f.settle();
  expect([f.paths(), f.index()]).toEqual([[a, b, c], 2]);
  // What is already in view leaves only the layer to go.
  const again = f.open('drawer');
  f.route.view(c);
  again();
  f.settle();
  expect(f.index()).toBe(2);
  // A layer that stays open over the new view gets an entry there.
  f.open('tasks');
  f.route.view(a);
  f.settle();
  expect([f.paths(), f.index()]).toEqual([[a, b, c, a, a], 4]);
});

test('a view chosen while history steps back is written once it has arrived', () => {
  const f = conversation();
  const remove = f.open('dialog');
  remove();
  f.window.tick();
  f.route.view(c);
  f.route.go('/settings');
  expect(f.route.path()).toBe(b);
  f.settle();
  expect([f.paths(), f.route.path()]).toEqual([[a, b, c, '/settings'], '/settings']);
});

test('a replaced view reaches the entry below the layers', () => {
  const f = conversation();
  const remove = f.open('dialog');
  f.seen.length = 0;
  f.route.view(c, 'replace');
  f.route.view(c, 'push', { from: 'search', sequence: 2 });
  f.settle();
  // The layer still open lies above the new view, not above the one that was replaced.
  expect(f.paths().slice(0, 2)).toEqual([a, c]);
  expect(f.seen.every((path) => path === c)).toBe(true);
  remove();
  f.settle();
  f.window.user(-1);
  expect(f.route.path()).toBe(c);
});

test('an address replaced under a layer, settings and the way home all skip its entry', () => {
  const f = conversation();
  const drawer = f.open('drawer');
  f.route.go('/settings');
  drawer();
  f.settle();
  expect([f.paths(), f.index()]).toEqual([[a, b, '/settings'], 2]);
  const dialog = f.open('dialog');
  f.route.replace('/settings/tools');
  f.settle();
  expect([f.route.path(), f.index()]).toEqual(['/settings/tools', 3]);
  f.route.home();
  f.settle();
  expect([f.route.path(), f.index()]).toEqual([b, 1]);
  dialog();
});

test('a reload on the entry of a layer steps back to its view', () => {
  const f = historyWindow(a, { ovh: 0 });
  // As a reload finds it: the page stands on the entry of a layer that no longer exists.
  f.view.history.pushState({ ovh: 0, layer: 1 }, '');
  f.unwatch();
  f.route.watch(() => {});
  f.settle();
  expect([f.index(), f.listening()]).toEqual([0, 1]);
});

test('the page listens to history only while someone watches the route', () => {
  const f = historyWindow();
  const second = f.route.watch(() => {});
  f.unwatch();
  expect(f.listening()).toBe(1);
  second();
  expect(f.listening()).toBe(0);
});
