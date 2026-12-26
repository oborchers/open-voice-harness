import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { InboxSeenReport, TranscriptEntry } from '@ovh/core/contracts';
import { entry, fakes, snapshot, spoken } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { inViewWatcher } = await import('../../apps/web/platform/in-view');
const { threadItems } = await import('../../apps/web/state/thread');

/** Stands in for the browser's layout: what is in view, what lies on top, and the clock. */
function screen() {
  const watched = new Set<Element>();
  const places: Element[] = [];
  let report: IntersectionObserverCallback = () => {};
  const ticks = new Map<number, () => void>();
  const state = { visible: true, covered: false, clocks: 0 };
  const view = window as unknown as Record<string, unknown>;
  const before = {
    IntersectionObserver: view['IntersectionObserver'],
    setInterval: view['setInterval'],
    clearInterval: view['clearInterval'],
  };
  view['IntersectionObserver'] = class {
    constructor(callback: IntersectionObserverCallback) {
      report = callback;
    }
    observe(element: Element) {
      watched.add(element);
      // Each row gets a place of its own, where a hit test finds it.
      const top = places.push(element) - 1;
      element.getBoundingClientRect = () => ({ left: 0, width: 0, top, height: 0 }) as DOMRect;
    }
    unobserve = (element: Element) => void watched.delete(element);
    disconnect = () => watched.clear();
  };
  view['setInterval'] = (work: () => void) => {
    ticks.set(++state.clocks, work);
    return state.clocks;
  };
  view['clearInterval'] = (id: number) => void ticks.delete(id);
  const cover = document.createElement('div');
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (state.visible ? 'visible' : 'hidden'),
  });
  document.elementFromPoint = (_, y) => (state.covered ? cover : (places[y] ?? null));
  const move = (elements: Element[], ratio: number) =>
    report(
      elements.map(
        (target) => ({ target, isIntersecting: ratio > 0, intersectionRatio: ratio }) as never,
      ),
      undefined as never,
    );
  return {
    watched,
    state,
    running: () => ticks.size,
    show: (...elements: Element[]) => move(elements, 1),
    hide: (...elements: Element[]) => move(elements, 0),
    /** Lets the clock run. Five ticks are about a second. */
    wait(count: number) {
      for (let i = 0; i < count; i++) for (const work of [...ticks.values()]) work();
    },
    restore() {
      Object.assign(view, before);
      Reflect.deleteProperty(document, 'visibilityState');
    },
  };
}

const row = () => document.body.appendChild(document.createElement('div'));

let layout: ReturnType<typeof screen> | undefined;
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    unmount = () => {};
    await Promise.resolve();
  });
  layout?.restore();
  layout = undefined;
  document.body.innerHTML = '';
  sessionStorage.clear();
});

test('a row counts once, after about a second in view on a visible and uncovered page', () => {
  const page = (layout = screen());
  const watcher = inViewWatcher();
  const element = row();
  let seen = 0;
  watcher.watch(element, () => seen++);
  expect(page.running()).toBe(0);
  page.show(element);
  page.wait(4);
  expect(seen).toBe(0);
  page.wait(1);
  expect(seen).toBe(1);
  expect([page.watched.size, page.running()]).toEqual([0, 0]);
});

test('hidden, covered, inert or out of view starts the second again', () => {
  const page = (layout = screen());
  const watcher = inViewWatcher();
  const element = row();
  let seen = 0;
  const stop = watcher.watch(element, () => seen++);
  page.show(element);
  const breaks: [() => void, () => void][] = [
    [() => (page.state.visible = false), () => (page.state.visible = true)],
    [() => (page.state.covered = true), () => (page.state.covered = false)],
    [() => element.setAttribute('inert', ''), () => element.removeAttribute('inert')],
  ];
  for (const [begin, end] of breaks) {
    page.wait(4);
    begin();
    page.wait(8);
    end();
  }
  page.wait(4);
  // Timers of a hidden page can stand still, so the change of visibility itself counts.
  document.dispatchEvent(new Event('visibilitychange'));
  page.wait(4);
  page.hide(element);
  expect(page.running()).toBe(0);
  page.show(element);
  page.wait(4);
  expect(seen).toBe(0);
  stop();
  stop();
  expect([page.watched.size, page.running()]).toEqual([0, 0]);
});

test('a row needs half of it in view, and a browser without observers watches nothing', () => {
  const page = (layout = screen());
  const watcher = inViewWatcher();
  const element = row();
  watcher.watch(element, () => {});
  page.hide(element);
  expect(page.running()).toBe(0);
  const view = window as unknown as Record<string, unknown>;
  view['IntersectionObserver'] = undefined;
  inViewWatcher().watch(row(), () => {})();
  expect(page.watched.size).toBe(1);
});

const message = (sequence: number) => parseId('msg', `msg_${String(sequence).padStart(26, '0')}`);
const task = parseId('task', 'task_00000000000000000000000001');
const replyCall = parseId('call', 'call_00000000000000000000000001');
const checkCall = parseId('call', 'call_00000000000000000000000002');
const event = (sequence: number, extra: Partial<TranscriptEntry>): TranscriptEntry => ({
  ...entry(1, sequence, 'agent', 'All set.'),
  ...extra,
});
const reply = (sequence: number, state: 'completed' | 'input_required') =>
  event(sequence, {
    toolEvent: { kind: 'task_reply', state, tool: 'send', callId: replyCall },
  });
const submit = event(3, {
  toolEvent: { kind: 'agent_call', state: 'running', tool: 'check', callId: checkCall },
  taskId: task,
});
const result = event(4, {
  toolEvent: { kind: 'agent_result', state: 'completed', tool: 'check', callId: checkCall },
  taskId: task,
});

test('a row names the entry it shows, and a merged row takes the newer version', () => {
  const history = [
    event(1, { messageId: message(1), sender: 'planner' }),
    event(2, { messageId: message(2) }),
    submit,
    result,
    reply(5, 'completed'),
    reply(6, 'input_required'),
  ];
  const rows = threadItems(history, {}, history[0]!.conversationId);
  expect(rows.map((item) => item.inbox)).toEqual([
    { id: message(1), readRevision: 0 },
    undefined,
    { id: task, readRevision: 4 },
    { id: replyCall, readRevision: 5 },
    undefined,
  ]);
});

async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}

test('rows in view go to the server together, a tool result only once it is opened', async () => {
  const page = (layout = screen());
  const app = fakes();
  const reports: InboxSeenReport[] = [];
  app.ports.api.inbox.seen = (report) => {
    reports.push(report);
    return Promise.resolve({ items: [] });
  };
  document.body.innerHTML = '<div id="root"></div>';
  await push(() => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
  });
  const start = [...document.querySelectorAll('button')].find(
    (node) => node.textContent.trim() === 'Start conversation',
  )!;
  await push(() => start.click());
  await push(() => app.events().snapshot(snapshot(1)));
  await push(() => {
    app.events().event(spoken(event(1, { messageId: message(1), sender: 'planner' })));
    app.events().event(spoken(reply(2, 'completed')));
    app.events().event(spoken(submit));
    app.events().event(spoken(result));
  });
  const lines = [...document.querySelectorAll('[data-session-message] > summary')];
  const output = document.querySelector(`#tool-${checkCall} pre`)!;
  expect([...page.watched]).toEqual([...lines, output]);
  await push(() => {
    page.show(...lines);
    page.wait(5);
  });
  expect(reports).toEqual([
    {
      items: [
        { id: message(1), readRevision: 0 },
        { id: replyCall, readRevision: 2 },
      ],
    },
  ]);
  await push(() => {
    page.show(output);
    page.wait(5);
  });
  expect(reports[1]).toEqual({ items: [{ id: task, readRevision: 4 }] });
});
