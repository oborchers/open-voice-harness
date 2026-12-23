import type { Artifact, CallId, TranscriptEntry } from '@ovh/core/contracts';
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { conversationId, entry, fakes, record, session, snapshot } from './web-fakes';
import type { Fakes } from './web-fakes';
import { threadItems } from '../../apps/web/state/thread';
import { groupToolCalls } from '../../apps/web/state/tool-groups';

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
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}

const id = (n: number) => `art_${String(n).padStart(26, '0')}`;
function artifact(n: number, fields: Partial<Artifact> = {}, owner = 1): Artifact {
  return {
    id: id(n) as Artifact['id'],
    sessionId: session(owner) as Artifact['sessionId'],
    state: 'open',
    data: {
      title: `Draft ${n}`,
      text: `Wording of draft ${n}\nsecond line`,
      revision: 1,
      changedBy: { kind: 'model' },
      updatedAt: '2026-12-12T13:00:00.000Z',
    },
    ...fields,
  };
}

const callId = 'call_00000000000000000000000001' as CallId;
/** The transcript rows of a call that opened a text. */
const opened = (n: number): TranscriptEntry[] => [
  {
    ...entry(n, 3, 'agent', ''),
    toolEvent: { kind: 'tool_call', tool: 'artifact', source: 'Runtime', state: 'running', callId },
  },
  {
    ...entry(n, 4, 'agent', ''),
    toolEvent: {
      kind: 'tool_result',
      tool: 'artifact',
      source: 'Runtime',
      state: 'completed',
      callId,
      title: 'Draft 1',
      artifactId: id(1) as Artifact['id'],
    },
  },
];

async function render(value: Fakes, path = `/c/${conversationId(1)}`) {
  document.body.innerHTML = '<div id="root"></div>';
  // Timed resets, such as the copy confirmation, stay until the test has read them.
  const later = value.env.later;
  value.env.later = (work, ms) => (ms ? () => {} : later(work));
  value.env.route.replace(path);
  await push(() => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
  });
}
/** The stream reports the selected conversation and the text it holds open. */
const report = (app: Fakes, shown?: Artifact) =>
  push(() => app.events().snapshot({ ...snapshot(1), ...(shown ? { artifact: shown } : {}) }));
const changed = (app: Fakes, value: Artifact) => push(() => app.events().event(record(value)));

const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find(
    (button) =>
      !button.closest('[inert]') &&
      (button.getAttribute('aria-label') ?? button.textContent.trim()) === name,
  );
const card = () =>
  [...document.querySelectorAll('button')].find((button) =>
    button.textContent.includes('Open text'),
  )!;
const panel = () => document.querySelector('section[aria-labelledby]');
const log = () => document.querySelector('[role="log"]')!;
const click = (name: string) => push(() => named(name)!.click());

test('a shown text stands beside the conversation, stays closed and opens from its card', async () => {
  const app = fakes();
  app.artifacts[id(1)] = artifact(1);
  app.histories[conversationId(1)] = opened(1);
  await render(app);
  await report(app, artifact(1));
  expect(panel()?.textContent).toContain('Wording of draft 1');
  expect(panel()?.querySelector('br')).not.toBeNull();
  expect(log().closest('[inert]')).toBeNull();
  await click('Copy text');
  expect(app.env.values.get('clipboard')).toBe(artifact(1).data.text);
  expect(panel()?.textContent).toContain('Copied');

  await click('Close text');
  expect(panel()).toBeNull();
  expect(app.log).toContain('artifact close');
  await changed(app, artifact(1, { state: 'closed' }));
  expect(panel()).toBeNull();
  await report(app);
  expect(panel()).toBeNull();

  await push(() => card().click());
  expect(app.log).toContain('artifact open');
  await changed(app, artifact(1));
  expect(panel()?.textContent).toContain('Draft 1');
  // The model opens another one, then closes it. An old closed text changes nothing.
  await changed(app, artifact(2));
  await changed(app, artifact(1, { state: 'closed' }));
  expect(panel()?.textContent).toContain('Draft 2');
  await changed(app, artifact(2, { state: 'closed' }));
  expect(panel()).toBeNull();
});

test('a refused close or open says so and keeps what the server holds', async () => {
  const app = fakes();
  app.artifacts[id(1)] = artifact(1);
  app.histories[conversationId(1)] = opened(1);
  app.fail = new Set(['artifact close', 'artifact open']);
  await render(app);
  await report(app, artifact(1));
  await click('Close text');
  expect(panel()?.textContent).toContain('Couldn’t close the text.');
  await changed(app, artifact(1, { state: 'closed' }));
  await push(() => card().click());
  expect(document.body.textContent).toContain('Couldn’t open the text.');
});

test('a copy the browser refuses is announced', async () => {
  const app = fakes();
  app.env.copy = () => Promise.reject(new Error('denied'));
  await render(app);
  await report(app, artifact(1));
  await click('Copy text');
  expect(panel()?.textContent).toContain('Couldn’t copy');
});

test('Escape closes the text and the copy confirmation goes away again', async () => {
  const app = fakes();
  await render(app);
  const timed: (() => void)[] = [];
  const later = app.env.later;
  app.env.later = (work, ms) => {
    if (!ms) return later(work);
    timed.push(work);
    return () => {};
  };
  await report(app, artifact(1));
  await click('Copy text');
  expect(panel()?.textContent).toContain('Copied');
  await push(() => timed.forEach((work) => work()));
  expect(panel()?.textContent).not.toContain('Copied');
  await push(() =>
    panel()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })),
  );
  expect(panel()).not.toBeNull();
  await push(() =>
    panel()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(panel()).toBeNull();
});

test('a text from another agent names it on the card and under the title', async () => {
  const app = fakes();
  const from = { kind: 'client' as const, name: 'content-agent' };
  const text = (revision: number) => {
    const made = artifact(1);
    return { ...made, data: { ...made.data, revision, changedBy: from } };
  };
  const event = { kind: 'tool_result' as const, state: 'completed' as const };
  const created = { ...event, tool: 'artifact_create', source: from.name, title: 'Draft 1' };
  app.histories[conversationId(1)] = [
    { ...entry(1, 3, 'agent', ''), toolEvent: { ...created, artifactId: id(1) as Artifact['id'] } },
  ];
  await render(app);
  expect(card().textContent).toContain('content-agent · ');
  await report(app, text(1));
  expect(panel()?.textContent).toContain('From content-agent · ');
  await changed(app, text(2));
  expect(panel()?.textContent).toContain('Changed by content-agent · ');
});

test('a card without a title still offers its text', async () => {
  const app = fakes();
  app.histories[conversationId(1)] = opened(1).map((row) => {
    const event = { ...row.toolEvent! };
    delete event.title;
    return { ...row, toolEvent: event };
  });
  await render(app);
  expect(card().querySelector('span span')?.textContent).toBe('Text');
});

test('an area opened later lies in front of the text until it closes', async () => {
  const app = fakes();
  await render(app);
  await click('Tasks');
  expect(panel()).toBeNull();
  await report(app, artifact(1));
  expect(panel()).not.toBeNull();
  await click('Tasks');
  expect(panel()).toBeNull();
  await click('Close tasks');
  expect(panel()).not.toBeNull();
  await click('Inbox, 0 unread');
  expect(panel()).toBeNull();
  await click('Inbox, 0 unread');
  expect(panel()).not.toBeNull();
});

test('a text that appears takes the place of an area opened before it', async () => {
  const app = fakes();
  await render(app);
  await report(app);
  await click('Inbox, 0 unread');
  await changed(app, artifact(1));
  expect(panel()?.textContent).toContain('Draft 1');
});

test('on a phone the text covers only the history and Back closes it', async () => {
  const app = fakes([narrowQuery]);
  app.artifacts[id(1)] = artifact(1);
  await render(app);
  await report(app, artifact(1));
  expect(panel()?.textContent).toContain('Wording of draft 1');
  expect(log().closest('[inert]')).not.toBeNull();
  const field = document.querySelector('textarea')!;
  expect(field.closest('[inert]')).toBeNull();
  await push(() => app.env.route.dismiss());
  expect(app.log).toContain('artifact close');
  expect(panel()).toBeNull();
  expect(log().closest('[inert]')).toBeNull();
});

test('during a call on a phone the empty field makes room for the text', async () => {
  const app = fakes([narrowQuery]);
  app.artifacts[id(1)] = artifact(1);
  await render(app, '/');
  await click('Start conversation');
  await report(app);
  const field = () => document.querySelector('textarea');
  const keys = () => document.querySelector('.dock-stack')!.className;
  expect(field()).not.toBeNull();
  expect(keys()).toBe('dock-stack');
  await report(app, artifact(1));
  expect(panel()?.textContent).toContain('Wording of draft 1');
  expect(field()).toBeNull();
  expect(keys()).toContain('is-reading');
  expect(named('End call')).toBeDefined();
  await report(app);
  expect(field()).not.toBeNull();
});

test('a viewed conversation shows its own text, never the one of the selected conversation', async () => {
  const app = fakes();
  const own = artifact(2, {}, 2);
  app.artifacts[id(2)] = own;
  const window = app.ports.api.window.bind(app.ports.api);
  app.ports.api.window = async (target, read, signal) => ({
    ...(await window(target, read, signal)),
    ...(target === conversationId(2) ? { artifact: own } : {}),
  });
  await render(app);
  await report(app, artifact(1));
  expect(panel()?.textContent).toContain('Draft 1');
  await push(() => app.env.route.go(`/c/${conversationId(2)}`));
  expect(panel()?.textContent).toContain('Draft 2');
  expect(panel()?.textContent).not.toContain('Draft 1');
  await changed(app, artifact(3));
  expect(panel()?.textContent).toContain('Draft 2');
  await click('Close text');
  expect(panel()).toBeNull();
  await push(() => app.env.route.go(`/c/${conversationId(1)}`));
  expect(panel()?.textContent).toContain('Draft 3');
});

const list = 'Intro stays.\n\n- First tree\n- Second tree\n  - Small hedge\n\nEnd stays.';
/** The second revision of a text in which `passage` is new. */
function edited(passage: string, text = list): Artifact {
  const start = text.indexOf(passage);
  const base = artifact(1);
  return {
    ...base,
    data: {
      ...base.data,
      text,
      revision: 2,
      previous: 'Before',
      lastEdits: [{ start, end: start + passage.length }],
    },
  };
}
const marked = () =>
  [...document.querySelectorAll('[data-changed]')].map((node) =>
    node.textContent.replaceAll('\n', ' ').trim(),
  );

test('a change marks its smallest block for a moment, and reading it again marks nothing', async () => {
  const app = fakes();
  await render(app);
  const timed: (() => void)[] = [];
  const later = app.env.later;
  app.env.later = (work, ms) => {
    if (!ms) return later(work);
    timed.push(work);
    return () => {};
  };
  const text = { ...artifact(1), data: { ...artifact(1).data, text: list } };
  await report(app, text);
  expect(marked()).toEqual([]);
  expect(named('Undo last change')?.hasAttribute('disabled')).toBe(true);
  await changed(app, edited('Small hedge'));
  expect(marked()).toEqual(['Small hedge']);
  expect(panel()?.textContent).toContain('Text updated');
  await push(() => timed.splice(0).forEach((work) => work()));
  expect(marked()).toEqual([]);
  expect(panel()?.textContent).not.toContain('Text updated');
  await changed(app, edited('Small hedge'));
  await report(app, edited('Small hedge'));
  expect(marked()).toEqual([]);
});

test('every kind of block can carry the mark, and a text that appears has none', async () => {
  const app = fakes();
  await render(app);
  await report(app, edited('First'));
  expect(marked()).toEqual([]);
  const blocks: [string, string, string][] = [
    ['## Head\n\nBody', 'Head', 'Head'],
    ['| a |\n| - |\n| cell |', 'cell', 'cell'],
    ['> quoted line', 'quoted', 'quoted line'],
    ['```\ncode line\n```', 'code', 'code line'],
  ];
  let revision = 2;
  for (const [text, passage, block] of blocks) {
    const next = edited(passage, text);
    await changed(app, { ...next, data: { ...next.data, revision: ++revision } });
    expect(marked()).toEqual([block]);
  }
  const bare = edited('First');
  delete bare.data.lastEdits;
  await changed(app, { ...bare, data: { ...bare.data, revision: revision + 1 } });
  expect(marked()).toEqual([]);
});

test('Undo takes back the shown revision and says when it could not', async () => {
  const app = fakes();
  app.artifacts[id(1)] = edited('First');
  await render(app);
  await report(app, edited('First'));
  await click('Undo last change');
  expect(app.log).toContain('artifact undo');
  expect(panel()?.textContent).not.toContain('Couldn’t undo');
  app.fail = new Set(['artifact undo']);
  await click('Undo last change');
  expect(panel()?.textContent).toContain('Couldn’t undo the change.');
});

test('a call that opened a text is a row of its own, not part of a group of calls', () => {
  const call = (sequence: number, tool: string): TranscriptEntry => ({
    ...entry(1, sequence, 'agent', ''),
    toolEvent: { kind: 'tool_call', tool, source: 'Runtime', state: 'running' },
  });
  const rows = groupToolCalls(
    threadItems([call(1, 'status'), ...opened(1), call(5, 'status')], {}, conversationId(1)),
  );
  expect(rows.map((row) => row.toolEvent?.artifactId ?? row.calls?.length)).toEqual([
    1,
    id(1),
    1,
  ] as never);
});

test('a text shows an image of its conversation and no other address', async () => {
  const app = fakes();
  await render(app);
  const file = `upl_${'1'.repeat(26)}`;
  const text = `![A chart](${file})\n\n![Elsewhere](https://example.com/pixel.png)`;
  await report(app, artifact(1, { data: { ...artifact(1).data, text } }));
  const images = () =>
    [...panel()!.querySelectorAll('img')].map((image) => image.getAttribute('src'));
  expect(images()).toEqual([`/v1/conversations/${conversationId(1)}/attachments/${file}`]);
  expect(panel()!.textContent).toContain('Elsewhere');
  await click('Open A chart');
  expect(document.querySelector('[role="dialog"] img')!.getAttribute('alt')).toBe('A chart');
  await click('Close');

  // A file that cannot be loaded leaves a note, not a broken picture.
  await push(() => panel()!.querySelector('img')!.dispatchEvent(new window.Event('error')));
  expect(panel()!.textContent).toContain('This image cannot be displayed.');
});
