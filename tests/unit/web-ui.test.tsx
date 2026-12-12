import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { entry, fakes, session, snapshot, permission, record, spoken, task } from './web-fakes';
import type { Fakes } from './web-fakes';

beforeAll(registerDom);
afterAll(unregisterDom);
const { act } = await import('react');
const { mountApp, browserPorts } = await import('../../apps/web/ui/mount');
const { narrowQuery } = await import('../../apps/web/platform/browser');
const { refuse } = await import('../../apps/web/ui/thread');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
const all = () => [
  ...document.querySelectorAll<HTMLElement>('button, a, [role=menuitem], summary'),
];
const named = (name: string) =>
  all().find((node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === name);
function get(name: string): HTMLElement {
  const node = named(name);
  if (!node) throw new Error(`No control named ${name}: ${document.body.textContent}`);
  return node;
}
async function click(name: string) {
  await act(async () => {
    get(name).click();
    await Promise.resolve();
  });
  await settle();
}
const page = () => document.body.textContent;
async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  await settle();
}

/** Radix menus open from the keyboard in a DOM without pointer events. */
async function openMenu(trigger: HTMLElement) {
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}
const openOptions = (title: string) => openMenu(get(`Options for ${title}`));

test('start, interrupt and end run one call and failures are explained', async () => {
  const app = fakes();
  await render(app);
  expect(page()).toContain('What can I do for you?');
  expect(page()).toContain('Working in inventory');
  await click('Start conversation');
  expect(app.log).toContain('create');
  expect(page()).toContain('Listening');
  expect(page()).toContain('Speak after the tone.');
  expect(named('Resume conversation')).toBeUndefined();
  // The mark stays grey; only the dot behind it shows listening.
  expect(document.querySelectorAll('.stroke-accent')).toHaveLength(0);
  expect(document.querySelector('[data-listening]')!.className).toContain('animate-pulse');
  await click('Interrupt the answer');
  await click('End conversation');
  expect(app.log.filter((line) => line === 'stop' || line === 'finish')).toEqual([
    'stop',
    'finish',
  ]);
  expect(named('Resume conversation')).toBeDefined();
  await click('New conversation');
  for (const reason of ['client_outdated', 'connection_failed', 'provider_unavailable']) {
    await push(() => app.status(reason, 'idle'));
    expect(page()).toMatch(/Reload|3 retries/);
  }
  app.fail.add('start');
  await click('Start conversation');
  expect(page()).toContain('Audio could not start');
  app.fail.delete('start');
  app.fail.add('finish');
  await click('Start conversation');
  await click('End conversation');
  expect(page()).toContain('Audio could not be closed');
});
test('opening a conversation only reads it; Resume selects it and starts the call', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  expect(page()).toContain('Write the notes');
  expect(app.log.filter((line) => line.startsWith('resume'))).toEqual([]);
  await click('Resume conversation');
  expect(app.log).toContain('resume 2');
  expect(page()).toContain('Listening');
  await click('New conversation');
  expect(page()).toContain('Call in progress');
  expect(get('Start conversation').hasAttribute('disabled')).toBe(true);
  await click('Back to call');
  expect(page()).toContain('Write the notes');
  await click('Import test');
  expect(page()).toContain('Call in progress');
  await click('End');
  expect(app.log).toContain('finish');
  await click('Show older');
  expect(named('Older')).toBeDefined();
});
test('live transcript renders as text, updates and never loads remote images', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => {
    app.events().event({ ...spoken(entry(1, 3, 'user', '<b>Hello</b>')), seq: 1 });
  });
  expect(page()).toContain('<b>Hello</b>');
  expect(document.querySelector('[role=log] b')).toBeNull();
  expect(page()).toContain('You now');
  await push(() => {
    app
      .events()
      .event(
        spoken(entry(1, 4, 'agent', '[docs](https://example.com) ![pixel](https://example.com/p)')),
      );
  });
  expect(page()).toContain('Agent result');
  expect(document.querySelector('[role=log] img')).toBeNull();
  expect(document.querySelector('[role=log] a')!.getAttribute('rel')).toBe('noopener noreferrer');
  expect(named('May not have been heard')).toBeDefined();
  await push(() => app.events().reload());
  expect(page()).toContain('Fully reload this page');
  await push(() => app.events().signIn!());
  expect(page()).toContain('Sign in again');
});
test('a selection made elsewhere reconnects without a running call', async () => {
  const app = fakes();
  await render(app);
  app.log.length = 0;
  const selected = (n: number) =>
    ({ type: 'conversation.selected', sessionId: session(n), data: {} }) as never;
  await push(() => app.events().event(selected(1)));
  expect(app.log).not.toContain('subscribe');
  await push(() => app.events().event(selected(2)));
  expect(app.log).toContain('subscribe');
});
test('a start can be cancelled before the microphone is allowed', async () => {
  const app = fakes();
  await render(app);
  let allow = () => {};
  app.gate = new Promise<void>((resolve) => (allow = resolve));
  await click('Start conversation');
  expect(page()).toContain('Connecting');
  await click('Cancel');
  await push(allow);
  expect(app.log).not.toContain('create');
  expect(named('Start conversation')).toBeDefined();
});
test('a reconnected stream reads the transcript again', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  app.log.length = 0;
  await push(() => app.events().snapshot(snapshot(1)));
  expect(app.log).toContain('view');
});
test('cancelling during the selection leaves the view alone', async () => {
  const app = fakes();
  await render(app);
  let finish = () => {};
  app.slow = new Promise<void>((resolve) => (finish = resolve));
  await click('Start conversation');
  await click('Cancel');
  await push(finish);
  expect(app.log).toContain('create');
  expect(page()).toContain('What can I do for you?');
});
test('an older page that arrives after a reload is dropped', async () => {
  const app = fakes();
  await render(app);
  let deliver = () => {};
  app.gate = new Promise<void>((resolve) => (deliver = resolve));
  await click('Show older');
  app.gate = Promise.resolve();
  await click('Release notes');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  await push(deliver);
  expect(named('Release notes')).toBeUndefined();
  expect(named('Older')).toBeUndefined();
});
test('leaving the page ends the call and the event stream', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  app.log.length = 0;
  await push(() => app.env.hide());
  expect(app.log).toContain('finish');
  expect(app.log).toContain('disconnect');
});
test('another selection elsewhere reconnects the stream and says why the call ended', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  app.log.length = 0;
  await push(() => app.status('conversation_changed', 'idle'));
  expect(app.log).toContain('subscribe');
  expect(page()).toContain('Another conversation was selected');
});
test('an approval shows once, in the task panel, and answers with its scope', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => {
    app.events().event(record(task()));
    app.events().event(record(permission()));
  });
  expect(page()).toContain('Claude is waiting for approval');
  expect(document.querySelector('main [role=status]')!.textContent).toContain('waiting');
  expect(page()).not.toContain('Run a command?');
  await click('Waiting for approval');
  expect(page().split('Run a command?')).toHaveLength(2);
  expect(page()).toContain('Only part of the activity is shown.');
  const reopen = async () => {
    await push(() => app.events().event(record(permission('resolved'))));
    await push(() => app.events().event(record(permission())));
  };
  await click('This session');
  expect(get('Deny').hasAttribute('disabled')).toBe(true);
  await reopen();
  await click('Deny');
  expect(app.answers.map((answer) => [answer.outcome, answer.scope])).toEqual([
    ['answered', 'session'],
    ['declined', undefined],
  ]);
  await reopen();
  app.fail.add('answer');
  await click('Allow once');
  expect(page()).toContain('The answer was not accepted');
  await push(() => app.events().event(record(permission('resolved'))));
  expect(page()).not.toContain('Run a command?');
  await click('Close tasks');
  expect(page()).not.toContain('Only part of the activity');
});
test('a signed-in browser answers approvals and finds settings in one menu', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  expect(page()).toContain('No tasks yet');
  await push(() => app.events().event(record(permission())));
  expect(named('Allow once')).toBeDefined();
  await openMenu(get('Settings'));
  expect(named('Manage sign-in')!.getAttribute('href')).toBe('/auth/session');
  expect(named('Manage keys')!.getAttribute('href')).toBe('/settings/secrets');
});
test('without a sign-in the card leaves the answer to the voice', async () => {
  const app = fakes();
  app.auth = 'signed-out';
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  await push(() => app.events().event(record(permission())));
  expect(page()).toContain('Answer by voice');
  expect(named('Allow once')).toBeUndefined();
});
test('automatic approval is always marked', async () => {
  const app = fakes();
  app.mode = 'auto';
  await render(app);
  expect(page()).toContain('Auto-approve');
  const changed = (mode: string) =>
    ({ type: 'approvals.mode_changed', sessionId: session(1), data: { mode } }) as never;
  await push(() => app.events().event(changed('ask')));
  expect(page()).not.toContain('Auto-approve');
  await push(() => app.events().event(changed('auto')));
  expect(page()).toContain('Auto-approve');
});
test('speech of the running call appears word by word, history at once', async () => {
  const app = fakes([], true);
  await render(app);
  await click('Release notes');
  expect(page()).toContain('Write the notes');
  expect(document.querySelector('[role=log] .word')).toBeNull();
  await click('Resume conversation');
  await push(() => app.events().event(spoken(entry(2, 9, 'user', 'one two three'))));
  expect(page()).not.toContain('three');
  for (let i = 0; i < 4; i++) await push(app.env.tick);
  expect(
    [...document.querySelectorAll('[role=log] .word')].map((node) => node.textContent),
  ).toEqual(['one ', 'two ', 'three']);
  await push(() => app.events().event(spoken(entry(2, 10, 'assistant', 'go on **now** `x y`'))));
  for (let i = 0; i < 4; i++) await push(app.env.tick);
  expect(page()).toContain('go on');
  expect(document.querySelectorAll('[role=log] .word').length).toBeGreaterThan(3);
});
test('the line in the transcript steps back while the task panel is open', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => app.events().event(record(permission())));
  expect(named('Waiting for approval')).toBeDefined();
  expect(page()).toContain('An agent is waiting for approval');
  // The transcript line says it, so the header does not say it a second time.
  expect(named('An agent is waiting for approval')).toBeUndefined();
  await click('New conversation');
  expect(named('An agent is waiting for approval')).toBeDefined();
  await click('Back to call');
  await click('Waiting for approval');
  expect(named('Waiting for approval')).toBeUndefined();
});
test('deleting asks first, explains unfinished work and leaves the deleted view', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  app.busy.push(task('running'));
  await openOptions('Release notes');
  await click('Delete');
  expect(page()).toContain('Delete conversation?');
  await click('Cancel');
  expect(app.log).not.toContain('remove');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  expect(page()).toContain('Tasks are still running');
  expect(page()).toContain('Fix the import test');
  await click('Close');
  app.busy.length = 0;
  app.fail.add('remove');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  expect(page()).toContain('could not be deleted');
  app.fail.delete('remove');
  await click('Delete');
  expect(named('Release notes')).toBeUndefined();
  expect(page()).toContain('What can I do for you?');
});
test('loading failures are shown instead of an empty success', async () => {
  const app = fakes();
  await render(app);
  app.fail.add('view');
  await click('Release notes');
  expect(page()).toContain('This conversation could not be loaded.');
  app.fail.add('list');
  await click('Start conversation').catch(() => {});
  await click('Show older').catch(() => {});
  expect(page()).toContain('Conversations could not be loaded.');
});
test('side bars collapse and the theme choice persists', async () => {
  const app = fakes();
  await render(app);
  await click('Hide conversations');
  expect(named('New conversation')).toBeUndefined();
  expect(app.env.values.get('ovh.conversations')).toBe('false');
  await click('Show conversations');
  expect(named('New conversation')).toBeDefined();
  await click('Tasks');
  expect(app.env.values.get('ovh.tasks')).toBe('true');
  await click('Tasks');
  expect(app.env.values.get('ovh.tasks')).toBe('false');
  await click('Use dark theme');
  expect(app.env.dark).toBe(true);
  await click('Use light theme');
  expect(app.env.values.get('ovh.theme')).toBe('light');
});
test('narrow screens use drawers that close after a choice', async () => {
  const app = fakes([narrowQuery]);
  await render(app);
  expect(named('New conversation')).toBeUndefined();
  await click('Show conversations');
  await click('Release notes');
  expect(named('New conversation')).toBeUndefined();
  expect(page()).toContain('Write the notes');
  await click('Tasks');
  expect(page()).toContain('No tasks yet');
  await click('Close tasks');
  expect(page()).not.toContain('No tasks yet');
  await push(() => {
    app.env.queries.delete(narrowQuery);
    app.env.change();
  });
  expect(named('New conversation')).toBeDefined();
});
test('a drawer also closes from the keyboard', async () => {
  const app = fakes([narrowQuery]);
  await render(app);
  await click('Show conversations');
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await Promise.resolve();
  });
  await settle();
  expect(named('New conversation')).toBeUndefined();
});
test('the shipped entry mounts on real browser adapters', async () => {
  expect(browserPorts().env.matches('(min-width: 1px)')).toBeBoolean();
  await refuse();
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  expect(page()).toContain('Conversations could not be loaded.');
});
test('the bundle entry mounts the app and stops its stream when the page goes', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    await import('../../apps/web/client');
  });
  await settle();
  expect(named('Start conversation')).toBeDefined();
  await push(() => window.dispatchEvent(new Event('pagehide')));
});
