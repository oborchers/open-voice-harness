import type { Artifact, CallStatus } from '@ovh/core/contracts';
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { conversationId, fakes, permission, record, session, snapshot, task } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { narrowQuery } = await import('../../apps/web/platform/browser');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
  sessionStorage.clear();
});

async function push(work: () => void = () => {}) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  for (let i = 0; i < 4; i++) await act(() => Bun.sleep(1));
}
async function render(value: Fakes, path = '/') {
  document.body.innerHTML = '<div id="root"></div>';
  value.env.route.replace(path);
  await push(() => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
  });
}

const artifactId = 'art_00000000000000000000000001' as Artifact['id'];
function text(data: Partial<Artifact['data']> = {}): Artifact {
  return {
    id: artifactId,
    sessionId: session(1) as Artifact['sessionId'],
    state: 'open',
    data: {
      title: 'Planting plan for the long side of the park',
      text: 'Two spades and a watering can.',
      revision: 1,
      changedBy: { kind: 'model' },
      updatedAt: '2026-12-12T13:00:00.000Z',
      ...data,
    },
  };
}
const report = (app: Fakes, shown?: Artifact) =>
  push(() => app.events().snapshot({ ...snapshot(1), ...(shown ? { artifact: shown } : {}) }));

const label = (node: Element) => node.getAttribute('aria-label') ?? node.textContent.trim();
/** A control that takes input: nothing the sheet covers. */
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role=menuitem]')].find(
    (node) => !node.closest('[inert]') && label(node) === name,
  );
const click = (name: string) => push(() => named(name)!.click());
const shown = () => document.querySelector('section[aria-labelledby]');
const sheet = () => shown()!.parentElement!;
const bar = () => sheet().querySelector('section[aria-label="Current call"]');
const field = () => document.querySelector('textarea')!;
const covered = (selector: string) => !!document.querySelector(selector)!.closest('[inert]');
/** Radix menus open from the keyboard in a DOM without pointer events. */
const openMenu = () =>
  push(() =>
    named('Text options')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    ),
  );

/** A call in this browser on a phone, with a text the model opened. */
async function reading(app = fakes([narrowQuery])) {
  app.artifacts[artifactId] = text();
  await render(app);
  await click('Start conversation');
  await report(app, text());
  return app;
}

function callState(app: Fakes) {
  const make = app.ports.createCall;
  let update!: Parameters<typeof make>[0];
  let resumed = 0;
  app.ports.createCall = (changed) => {
    update = changed;
    return { ...make(changed), resumeAudio: () => void resumed++ };
  };
  return {
    set: (state: Parameters<typeof update>[0]) => push(() => update(state)),
    resumed: () => resumed,
  };
}

test('on a phone the text covers header, history and input line, and Back brings them back', async () => {
  const app = fakes([narrowQuery]);
  app.artifacts[artifactId] = text();
  await render(app, `/c/${conversationId(1)}`);
  await report(app, text());
  for (const part of ['main > header', '[role="log"]', 'textarea'])
    expect(covered(part)).toBe(true);
  expect(bar()).toBeNull();
  await push(() => app.env.route.dismiss());
  expect(app.log).toContain('artifact close');
  expect(shown()).toBeNull();
  for (const part of ['main > header', '[role="log"]', 'textarea'])
    expect(covered(part)).toBe(false);
});

test('a call keeps microphone and hang-up on the text, and the draft waits underneath', async () => {
  const app = fakes([narrowQuery]);
  app.artifacts[artifactId] = text();
  await render(app);
  await click('Start conversation');
  await report(app);
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field(),
      'Ask about the oak',
    );
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await report(app, text());
  expect(covered('textarea')).toBe(true);
  expect([...bar()!.querySelectorAll('button')].map(label)).toEqual([
    'Mute microphone',
    'End call',
  ]);
  await click('Mute microphone');
  expect(app.log).toContain('mute true');
  await click('Unmute microphone');
  await click('End call');
  expect(app.log).toContain('finish');
  expect(bar()).toBeNull();
  expect(shown()).not.toBeNull();
  await click('Close text');
  expect(field().value).toBe('Ask about the oak');
  expect(covered('textarea')).toBe(false);
});

test('the bar says what is wrong with the call and offers the way out', async () => {
  const app = fakes([narrowQuery]);
  const call = callState(app);
  await reading(app);
  await call.set({ phase: 'reconnecting', status: 'reconnecting' });
  expect(bar()!.querySelector('[role=status]')!.textContent).toContain('Restoring connection');
  await call.set({ phase: 'active', status: 'interrupted', audioInterrupted: true });
  expect(bar()!.textContent).toContain('Audio paused. Tap to resume your call.');
  await click('Resume audio');
  expect(call.resumed()).toBe(1);
  await call.set({
    phase: 'active',
    status: 'idle_warning',
    idleWarning: 'Quiet call ending soon.',
  });
  expect(bar()!.textContent).toContain('Quiet call ending soon.');
  await click('Continue');
  expect(app.log).toContain('continue call');
});

test('a call elsewhere is named with its device, and a failed end stays visible', async () => {
  const app = fakes([narrowQuery]);
  app.auth = 'signed-in';
  const call: CallStatus['call'] = {
    id: 'original',
    conversationId: conversationId(2),
    title: 'Sample call',
    device: 'iPad',
    state: 'ready',
    durationSeconds: 15,
  };
  app.ports.api.callStatus = () => Promise.resolve({ call });
  app.ports.api.endDisplayedCall = () => Promise.reject(new Error('Lost response'));
  app.artifacts[artifactId] = text();
  await render(app, `/c/${conversationId(1)}`);
  await report(app, text());
  expect(bar()!.textContent).toContain('iPad');
  expect(named('Mute microphone')!.hasAttribute('disabled')).toBe(true);
  await click('End call');
  expect(bar()!.querySelector('[role=alert]')!.textContent).toContain(
    'Could not confirm that the call ended.',
  );
});

test('a waiting approval shows on the text and leads to it', async () => {
  const app = await reading();
  expect(named('Waiting for approval')).toBeUndefined();
  await push(() => {
    app.events().event(record(task()));
    app.events().event(record(permission()));
  });
  expect(sheet().textContent).toContain('Waiting for approval');
  await click('Waiting for approval');
  expect(document.body.textContent).toContain('Run a command?');
});

test('on a phone lying on its side the tasks of a covering page open over it', async () => {
  // Wider than a phone held upright, but low: a page keeps its sheet.
  const app = fakes(['(max-height: 500px)']);
  const made = text();
  const file = {
    id: 'upl_00000000000000000000000001',
    mediaType: 'text/html',
    name: 'page.html',
    size: 9,
  } as NonNullable<Artifact['data']['file']>;
  app.ports.api.downloadAttachment = () => Promise.resolve(new Blob(['<p>Hi</p>']));
  await render(app, `/c/${conversationId(1)}`);
  await report(app, { ...made, data: { ...made.data, text: '', file } });
  expect(covered('main > header')).toBe(true);
  await push(() => {
    app.events().event(record(task()));
    app.events().event(record(permission()));
  });
  await click('Waiting for approval');
  const tasks = document.querySelector('[role=dialog]')!;
  expect(tasks.textContent).toContain('Run a command?');
  expect(tasks.closest('[inert]')).toBeNull();
});

test('the head is one row, with the whole title, undo and delete in its menu', async () => {
  const app = await reading();
  const from = text({ changedBy: { kind: 'client', name: 'content-agent' }, previous: 'Before' });
  await report(app, from);
  expect(named('Undo last change')).toBeUndefined();
  expect(named('Delete text')).toBeUndefined();
  expect(shown()!.textContent).toContain('From content-agent');
  await openMenu();
  expect(document.querySelector('[role=menu]')!.textContent).toContain(from.data.title);
  await click('Undo last change');
  expect(app.log).toContain('artifact undo');
  await openMenu();
  await click('Delete text');
  expect(document.querySelector('[role=alertdialog]')!.textContent).toContain('Delete text?');
});
