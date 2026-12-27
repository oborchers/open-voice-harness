import type { Artifact, CallId, TranscriptEntry } from '@ovh/core/contracts';
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { conversationId, entry, fakes, record, session, snapshot, spoken } from './web-fakes';
import type { Fakes } from './web-fakes';
import { threadItems } from '../../apps/web/state/thread';
import { groupToolCalls } from '../../apps/web/state/tool-groups';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { narrowQuery } = await import('../../apps/web/platform/browser');
const { liveEntries } = await import('../../apps/web/ui/viewed-history');

let unmount = () => {};
const pointAt = document.elementFromPoint.bind(document);
/** The test DOM lays nothing out, so nothing is ever hit unless a test says what lies on top. */
function lookable(covered = () => false) {
  document.elementFromPoint = () =>
    covered() ? document.body : document.querySelector('section div[tabindex="0"]');
}

afterEach(async () => {
  document.elementFromPoint = pointAt;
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

test('a text with a topic names it on the card and above its title', async () => {
  const app = fakes();
  const made = artifact(1);
  const text = { ...made, data: { ...made.data, topic: 'Kitchen renovation' } };
  app.artifacts[id(1)] = text;
  app.histories[conversationId(1)] = opened(1);
  await render(app);
  expect(card().querySelector('[data-topic]')?.textContent).toBe('Kitchen renovation');
  await report(app, text);
  expect(panel()?.querySelector('[data-topic]')?.textContent).toBe('Kitchen renovation');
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
  lookable();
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

const area = () => panel()!.querySelector<HTMLElement>('div[tabindex="0"]')!;
const glows = () => area().hasAttribute('data-glow');
const reports = (app: Fakes) => app.log.filter((line) => line === 'artifact seen').length;
/** The second version of a text, of which this user had the first in sight. */
function unseen(): Artifact {
  const next = edited('Small hedge');
  return { ...next, data: { ...next.data, seenRevision: 1 } };
}

test('a change that was never in sight is marked when the text opens, and told once', async () => {
  lookable();
  const app = fakes();
  await render(app);
  await report(app, unseen());
  expect(marked()).toEqual(['Small hedge']);
  expect(glows()).toBe(true);
  await push(() => app.env.tick());
  expect(reports(app)).toBe(1);
});

test('a text that was never shown confirms its version and marks nothing', async () => {
  lookable();
  const app = fakes();
  await render(app);
  await report(app, edited('First'));
  expect(marked()).toEqual([]);
  expect(reports(app)).toBe(1);
  const read = edited('First');
  await report(app, { ...read, data: { ...read.data, seenRevision: 2 } });
  await push(() => app.env.tick());
  expect(reports(app)).toBe(1);
});

test('a change waits unseen while the page is hidden or the text is covered', async () => {
  let covered = true;
  let visible = false;
  lookable(() => covered);
  const app = fakes();
  app.env.pageVisible = () => visible;
  await render(app);
  await report(app, unseen());
  await push(() => app.env.tick());
  visible = true;
  await push(() => app.env.tick());
  expect([glows(), reports(app), named('Show change')]).toEqual([false, 0, undefined]);
  covered = false;
  await push(() => app.env.tick());
  expect([glows(), reports(app)]).toEqual([true, 1]);
});

test('after scrolling by hand a change waits behind Show change', async () => {
  lookable();
  const app = fakes();
  await render(app);
  const text = { ...artifact(1), data: { ...artifact(1).data, text: list, seenRevision: 1 } };
  await report(app, text);
  // The text area is 100 high, and the change lies 300 below its top until someone goes there.
  const scrolled = area();
  const rect = (top: number, height: number) => ({
    top,
    height,
    bottom: top + height,
    left: 0,
    width: 100,
  });
  const bounds = spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this === scrolled) return rect(0, 100) as DOMRect;
    return rect(300 - scrolled.scrollTop, 20) as DOMRect;
  });
  try {
    await push(() => {
      scrolled.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      scrolled.dispatchEvent(new Event('scroll'));
    });
    await changed(app, edited('Small hedge'));
    expect([scrolled.scrollTop, glows(), reports(app)]).toEqual([0, false, 0]);
    await click('Show change');
    expect(scrolled.scrollTop).toBe(260);
    await push(() => app.env.tick());
    expect([glows(), reports(app), named('Show change')]).toEqual([true, 1, undefined]);
  } finally {
    bounds.mockRestore();
  }
});

test('a deleted paragraph marks the block that took its place', async () => {
  const app = fakes();
  await render(app);
  await report(app, artifact(1));
  const cases: [string, number, string][] = [
    ['Intro.\n\n\n\nOutro.', 8, 'Outro.'],
    ['Intro.\n\n\n\n- First tree\n- Second tree', 8, 'First tree'],
    ['Intro.\n\n> quoted\n\n', 17, 'quoted'],
    ['- One\n\n\n\n- Three\n\nOutro.', 7, 'Three'],
  ];
  const gone = (at: number) => ({ start: at, end: at });
  let revision = 1;
  const show = async (text: string, ...lastEdits: ReturnType<typeof gone>[]) => {
    const base = artifact(1);
    await changed(app, { ...base, data: { ...base.data, text, revision: ++revision, lastEdits } });
  };
  for (const [text, at, block] of cases) {
    await show(text, gone(at));
    expect(marked()).toEqual([block]);
  }
  // A rewording and a deletion further down, and two deletions, mark both places.
  await show('Intro.\n\nMore.\n\n\n\nOutro.', { start: 0, end: 5 }, gone(15));
  expect(marked()).toEqual(['Intro.', 'Outro.']);
  await show('One.\n\n\n\nTwo.\n\n\n\nThree.', gone(6), gone(14));
  expect(marked()).toEqual(['Two.', 'Three.']);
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

const diagram = JSON.stringify({
  nodes: { you: 'You', ovh: 'OVH', session: 'Session' },
  steps: [
    { title: 'You ask', text: 'You say it aloud.', flows: ['you>ovh: task'] },
    { title: 'It is taken', flows: ['ovh>session: oldest', 'session>ovh'], off: ['you'] },
  ],
});
const fence = (source: string) => `\`\`\`ovh-steps\n${source}\n\`\`\``;
const walk = `## Way\n\n${fence(diagram)}\n\n${fence(diagram)}`;
function walking(data: Partial<Artifact['data']> = {}): Artifact {
  const base = artifact(1);
  return { ...base, data: { ...base.data, text: walk, ...data } };
}
const counter = () => document.querySelector('.steps [role="status"]')?.textContent;
const boxes = (state: string) =>
  [...document.querySelectorAll(`.steps-node[data-${state}]`)].map((node) => node.textContent);

test('a shown text draws its first diagram and a tap moves at once on every button', async () => {
  const app = fakes();
  app.artifacts[id(1)] = walking();
  await render(app);
  await report(app, walking());
  expect(document.querySelectorAll('.steps')).toHaveLength(1);
  // The second block stays code.
  expect(panel()!.querySelectorAll('.code-block')).toHaveLength(1);
  expect(counter()).toBe('Step 1 of 2: You ask');
  expect(boxes('on')).toEqual(['You', 'OVH']);
  expect(boxes('hidden')).toEqual(['Session']);
  expect(named('Previous step')?.getAttribute('aria-disabled')).toBe('true');

  await click('Next step');
  expect(app.log).toContain('artifact open');
  expect(counter()).toBe('Step 2 of 2: It is taken');
  expect(boxes('off')).toEqual(['You']);
  expect(named('Next step')?.getAttribute('aria-disabled')).toBe('true');
  await click('Replay step');
  expect(counter()).toBe('Step 2 of 2: It is taken');
  await click('Previous step');
  expect(counter()).toBe('Step 1 of 2: You ask');
});

test('the words of a step can be hidden and a screen reader keeps them', async () => {
  const app = fakes();
  await render(app);
  await report(app, walking({ place: { step: 9 } }));
  // A diagram with fewer steps shows its last.
  expect(counter()).toBe('Step 2 of 2: It is taken');
  const words = () => document.querySelector('.steps-words')!;
  expect(words().closest('.sr-only')).toBeNull();
  expect(words().textContent).toContain('OVH →  to Session: oldest');
  await click('Hide text');
  expect(app.env.values.get('ovh.stepsText')).toBe('false');
  expect(words().closest('.sr-only')).not.toBeNull();
  expect(document.querySelector('.steps-legend')?.textContent).toBe('1 oldest');
  await click('Show text');
  expect(document.querySelector('.steps-legend')).toBeNull();
});

test('the enlarged diagram has the same keys', async () => {
  const app = fakes();
  app.artifacts[id(1)] = walking();
  await render(app);
  await report(app, walking());
  await click('Enlarge diagram');
  const dialog = () => document.querySelector('[role="dialog"]');
  expect(dialog()?.querySelectorAll('.steps-node')).toHaveLength(3);
  await push(() => dialog()!.querySelector<HTMLButtonElement>('[aria-label="Next step"]')!.click());
  expect(dialog()?.textContent).toContain('It is taken');
  await push(() => dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
  expect(dialog()).toBeNull();
  expect(counter()).toBe('Step 2 of 2: It is taken');
});

test('a stored block that cannot be drawn stays code, and so does one in the conversation', async () => {
  const app = fakes();
  app.histories[conversationId(1)] = [entry(1, 1, 'agent', fence(diagram))];
  await render(app);
  await report(app, walking({ text: fence('{"nodes":{}}') }));
  expect(document.querySelector('.steps')).toBeNull();
  expect(panel()!.querySelector('.code-block')).not.toBeNull();
  expect(log().querySelector('.code-block')).not.toBeNull();
});

test('a passage that was asked for is gone to once and reported as no change', async () => {
  lookable();
  const app = fakes();
  await render(app);
  const timed: (() => void)[] = [];
  const later = app.env.later;
  app.env.later = (work, ms) => {
    if (!ms) return later(work);
    timed.push(work);
    return () => {};
  };
  const at = (time: string) =>
    walking({ seenRevision: 1, place: { time, range: { start: 0, end: 6 } } });
  await report(app, at('2026-12-27T10:00:00.000Z'));
  expect(marked()).toEqual(['Way']);
  expect(glows()).toBe(true);
  expect(panel()?.textContent).not.toContain('Text updated');
  await push(() => timed.splice(0).forEach((work) => work()));
  expect(marked()).toEqual([]);
  await report(app, at('2026-12-27T10:00:00.000Z'));
  expect(marked()).toEqual([]);
  // Asked again, it is gone to again.
  await changed(app, at('2026-12-27T10:01:00.000Z'));
  expect(marked()).toEqual(['Way']);
});

test('a passage elsewhere leaves a change unseen, and the next version counts as read', async () => {
  lookable();
  const app = fakes();
  const reported: number[] = [];
  const seen = app.ports.api.inbox.seen.bind(app.ports.api.inbox);
  app.ports.api.inbox.seen = (input) => {
    reported.push(...input.items.map((item) => item.readRevision));
    return seen(input);
  };
  await render(app);
  const received = { revision: 2, sender: 'content-agent', time: '2026-12-27T09:00:00.000Z' };
  const place = { time: '2026-12-27T10:00:00.000Z', range: { start: 0, end: 6 } };
  const lastEdits = [{ start: walk.length - 3, end: walk.length }];
  await report(app, walking({ revision: 2, seenRevision: 1, lastEdits, received, place }));
  await push(() => app.env.tick());
  expect([reports(app), reported]).toEqual([0, []]);
  const next = { ...received, revision: 3 };
  await changed(
    app,
    walking({ revision: 3, seenRevision: 1, received: next, place: { time: place.time } }),
  );
  await push(() => app.env.tick());
  expect(reported).toEqual([3]);
});

test('a change outside a passage is looked for once the passage has glowed', async () => {
  const app = fakes();
  await render(app);
  const timed: (() => void)[] = [];
  const later = app.env.later;
  app.env.later = (work, ms) => {
    if (!ms) return later(work);
    timed.push(work);
    return () => {};
  };
  lookable();
  const place = { time: '2026-12-27T10:00:00.000Z', range: { start: 0, end: 6 } };
  const lastEdits = [{ start: walk.length - 3, end: walk.length }];
  await report(app, walking({ revision: 2, seenRevision: 1, lastEdits, place }));
  await push(() => app.env.tick());
  expect([marked(), reports(app)]).toEqual([['Way'], 0]);
  await push(() => timed.splice(0).forEach((work) => work()));
  await push(() => app.env.tick());
  // The change is marked where it is, and seeing it confirms the version.
  expect(marked()).not.toContain('Way');
  expect(reports(app)).toBe(1);
});

test('a step tapped on another screen scrolls nothing here', async () => {
  const app = fakes();
  app.artifacts[id(1)] = walking();
  const scrolls = spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  try {
    await render(app);
    await report(app, walking());
    await changed(app, walking({ place: { step: 2 } }));
    expect([counter(), scrolls.mock.calls.length]).toEqual(['Step 2 of 2: It is taken', 0]);
    expect(document.querySelector('.steps-words')!.textContent).toContain('Left out: You');
    await click('Previous step');
    expect(scrolls.mock.calls.length).toBeGreaterThan(0);
  } finally {
    scrolls.mockRestore();
  }
});

test('a step that the server refuses goes back and says so', async () => {
  const app = fakes();
  app.artifacts[id(1)] = walking();
  app.fail = new Set(['artifact open']);
  await render(app);
  await report(app, walking());
  await click('Next step');
  expect(counter()).toBe('Step 1 of 2: You ask');
  expect(panel()?.textContent).toContain('Couldn’t change the step.');
});

test('a browser whose record of followed passages is unreadable goes there again', async () => {
  lookable();
  const app = fakes();
  app.env.values.set('ovh.places', '{');
  await render(app);
  const place = { time: '2026-12-27T10:00:00.000Z', range: { start: 0, end: 6 } };
  await report(app, walking({ place }));
  expect(marked()).toEqual(['Way']);
  app.env.values.set('ovh.places', '"one"');
  await changed(app, walking({ place: { ...place, time: '2026-12-27T10:01:00.000Z' } }));
  expect(marked()).toEqual(['Way']);
});

/** A picture of this width, with every node at its row and column. */
async function laidOut(width: number, work: () => Promise<void>) {
  const size = (
    name: 'clientWidth' | 'offsetLeft' | 'offsetTop',
    value: (node: Element) => number,
  ) =>
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: Element) {
        return value(this);
      },
    });
  const at = (node: Element) => [...node.parentElement!.children].indexOf(node);
  size('clientWidth', () => width);
  size('offsetLeft', (node) => at(node) * 160);
  size('offsetTop', (node) => at(node.parentElement!) * 90);
  const resized: (() => void)[] = [];
  const Original = window.ResizeObserver;
  window.ResizeObserver = class {
    constructor(report: () => void) {
      resized.push(report);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    await work();
    await push(() => resized.forEach((report) => report()));
  } finally {
    window.ResizeObserver = Original;
    for (const name of ['clientWidth', 'offsetLeft', 'offsetTop'])
      Reflect.deleteProperty(HTMLElement.prototype, name);
  }
}

test('a wide picture puts the names on the arrows while the words are hidden', async () => {
  const app = fakes();
  app.artifacts[id(1)] = walking();
  app.env.values.set('ovh.stepsText', 'false');
  const names = () => [...document.querySelectorAll('.steps-mark')].map((mark) => mark.textContent);
  await laidOut(600, async () => {
    await render(app);
    await report(app, walking());
    expect(names()).toEqual(['task']);
    expect(document.querySelectorAll('.steps-line.is-lit')).toHaveLength(1);
    await click('Next step');
    expect(names()).toEqual(['1oldest', '2']);
    // The marks of this picture stand near its left edge, so they grow to the right.
    const [first] = document.querySelectorAll<HTMLElement>('.steps-mark');
    expect(first!.style.translate).toBe('0 -50%');
    expect(document.querySelector('.steps-line.is-off')).not.toBeNull();
  });
});

test('a narrow picture numbers the arrows and leaves the names below', async () => {
  const app = fakes();
  app.env.values.set('ovh.stepsText', 'false');
  await laidOut(360, async () => {
    await render(app);
    await report(app, walking({ place: { step: 2 } }));
    expect([...document.querySelectorAll('.steps-mark')].map((mark) => mark.textContent)).toEqual([
      '1',
      '2',
    ]);
    expect(document.querySelector('.steps-map.is-named')).toBeNull();
  });
});

test('a text that came up at a passage does not count as read', async () => {
  const app = fakes();
  const reported: string[] = [];
  const seen = app.ports.api.inbox.seen.bind(app.ports.api.inbox);
  app.ports.api.inbox.seen = (input) => {
    reported.push(...input.items.map((item) => item.id));
    return seen(input);
  };
  await render(app);
  const received = { revision: 1, sender: 'content-agent', time: '2026-12-27T09:00:00.000Z' };
  const place = { time: '2026-12-27T10:00:00.000Z', range: { start: 0, end: 6 } };
  await report(app, walking({ received, place }));
  await push(() => app.env.tick());
  expect(reported).toEqual([]);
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

const at = (minute: number) => `2026-12-12T13:0${minute}:00.000Z`;
/** Three texts of one conversation, the third written last. The first is another sender's. */
function threeTexts(app: Fakes, owner = 1) {
  const from = { kind: 'client' as const, name: 'content-agent' };
  for (const n of [1, 2, 3]) {
    const made = artifact(n, { state: n === 2 ? 'open' : 'closed' }, owner);
    const received = { revision: 1, sender: from.name, time: at(n) };
    const data = { ...made.data, updatedAt: at(n) };
    app.artifacts[id(n)] = {
      ...made,
      data: n === 1 ? { ...data, changedBy: from, received } : data,
    };
  }
}
const shown = (app: Fakes, n: number): Artifact => ({ ...app.artifacts[id(n)]!, state: 'open' });
const rows = () =>
  [...document.querySelectorAll('[aria-label="Conversation texts"] button')].map(
    (row) => row.textContent,
  );
const position = () => document.querySelector('nav[aria-label="Texts"] p')?.textContent;

test('the area lists the texts above the files, counts both and opens the tapped one', async () => {
  const app = fakes();
  threeTexts(app);
  app.histories[conversationId(1)] = [
    {
      ...entry(1, 3, 'user', 'Here it is'),
      origin: 'typed',
      attachments: [{ kind: 'file', name: 'Plan.pdf', reference: 'https://example.test/plan.pdf' }],
    },
  ];
  await render(app);
  await report(app, app.artifacts[id(2)]);
  await click('Texts and files, 4 in this conversation');
  expect(rows()).toHaveLength(3);
  expect(rows()[0]).toContain('Draft 3');
  expect(rows()[1]).toContain('Shown · ');
  expect(rows()[2]).toContain('Unread · From content-agent · ');
  expect(document.querySelectorAll('[aria-label="Conversation files"] li')).toHaveLength(1);

  await push(() =>
    document.querySelectorAll<HTMLElement>('[aria-label="Conversation texts"] button')[0]!.click(),
  );
  expect(app.log).toContain('artifact open');
  expect(document.querySelector('[aria-label="Conversation texts"]')).toBeNull();
  await changed(app, shown(app, 3));
  await changed(app, artifact(2, { state: 'closed' }));
  expect(panel()?.textContent).toContain('Draft 3');
});

test('the pager steps through the texts in list order and keeps the focus', async () => {
  const app = fakes();
  threeTexts(app);
  await render(app);
  await report(app, shown(app, 3));
  expect(position()).toBe('1 of 3');
  expect(named('Previous text')!.getAttribute('aria-disabled')).toBe('true');
  await click('Previous text');
  expect(app.log).not.toContain('artifact open');

  const next = named('Next text')!;
  next.focus();
  await push(() => next.click());
  await changed(app, app.artifacts[id(2)]!);
  expect(position()).toBe('2 of 3');
  expect(panel()?.textContent).toContain('Wording of draft 2');
  expect(document.activeElement).toBe(next);
  await click('Next text');
  await changed(app, shown(app, 1));
  expect(position()).toBe('3 of 3');
  expect(named('Next text')!.getAttribute('aria-disabled')).toBe('true');
  await click('Previous text');
  expect(app.log.filter((line) => line === 'artifact open')).toHaveLength(3);
});

test('a single text has no pager, and a new one appears without a reload', async () => {
  const app = fakes();
  app.artifacts[id(1)] = artifact(1);
  await render(app);
  await report(app, artifact(1));
  expect(position()).toBeUndefined();
  expect(named('Texts and files, 1 in this conversation')).toBeDefined();
  app.artifacts[id(2)] = artifact(2, { state: 'closed' });
  await changed(app, app.artifacts[id(2)]!);
  expect(position()).toContain('of 2');
  expect(named('Texts and files, 2 in this conversation')).toBeDefined();
  // A text of another sender in a conversation without events shows as an inbox change.
  app.artifacts[id(3)] = artifact(3, { state: 'closed' });
  await push(() => app.events().event({ ...record(artifact(3)), type: 'inbox.changed', data: {} }));
  expect(named('Texts and files, 3 in this conversation')).toBeDefined();
});

test('a viewed conversation lists and pages its own texts', async () => {
  const app = fakes();
  threeTexts(app, 2);
  const window = app.ports.api.window.bind(app.ports.api);
  app.ports.api.window = async (target, read, signal) => ({
    ...(await window(target, read, signal)),
    ...(target === conversationId(2) ? { artifact: app.artifacts[id(2)]! } : {}),
  });
  await render(app, `/c/${conversationId(2)}`);
  await report(app);
  expect(named('Texts and files, 3 in this conversation')).toBeDefined();
  await click('Next text');
  expect(panel()?.textContent).toContain('Draft 1');
  expect(position()).toBe('3 of 3');
});

test('without texts and files the entry stays inactive, and a failed read can be repeated', async () => {
  const app = fakes();
  await render(app);
  await report(app);
  expect((named('Texts and files, None yet') as HTMLButtonElement).disabled).toBe(true);

  const failing = fakes();
  failing.artifacts[id(1)] = artifact(1, { state: 'closed' });
  failing.fail = new Set(['texts']);
  unmount();
  await render(failing);
  await report(failing);
  await click('Texts and files');
  expect(document.body.textContent).toContain('Couldn’t load the texts.');
  expect(document.body.textContent).not.toContain('No texts or files');
  failing.fail.delete('texts');
  await click('Try again');
  expect(rows()).toHaveLength(1);
});

test('a text that changes while paging keeps its place', async () => {
  const app = fakes();
  threeTexts(app);
  await render(app);
  await report(app, shown(app, 2));
  expect(position()).toBe('2 of 3');
  const held = app.artifacts[id(2)]!;
  app.artifacts[id(2)] = { ...held, data: { ...held.data, revision: 2, updatedAt: at(9) } };
  await changed(app, shown(app, 2));
  expect(position()).toBe('2 of 3');
  app.log.length = 0;
  await click('Next text');
  await changed(app, shown(app, 1));
  expect(position()).toBe('3 of 3');
});

test('coming back to a conversation reads its list again, and only the shown text is read', async () => {
  const app = fakes();
  threeTexts(app, 2);
  const window = app.ports.api.window.bind(app.ports.api);
  app.ports.api.window = async (target, read, signal) => ({
    ...(await window(target, read, signal)),
    ...(target === conversationId(2) ? { artifact: app.artifacts[id(2)]! } : {}),
  });
  const read: string[] = [];
  const setRead = app.ports.api.inbox.setRead.bind(app.ports.api.inbox);
  app.ports.api.inbox.setRead = (item, state) => {
    read.push(item.id);
    return setRead(item, state);
  };
  await render(app, `/c/${conversationId(2)}`);
  await report(app);
  expect(read).toEqual([]);
  await click('Next text');
  expect(read).toEqual([id(1)]);

  await push(() => app.env.route.go(`/c/${conversationId(1)}`));
  delete app.artifacts[id(3)];
  await push(() => app.env.route.go(`/c/${conversationId(2)}`));
  expect(named('Texts and files, 2 in this conversation')).toBeDefined();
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

const question = () => document.querySelector('[role="alertdialog"]');
const answer = (name: string) =>
  push(() =>
    [...question()!.querySelectorAll('button')]
      .find((button) => button.textContent === name)!
      .click(),
  );
const deleted = (app: Fakes, n: number) =>
  push(() =>
    app.events().event({
      ...record(artifact(n)),
      type: 'artifact.deleted',
      data: { id: id(n), by: 'user' },
    }),
  );
/** The rows as the server stores them after the text was deleted. */
function removed(rows: TranscriptEntry[]): TranscriptEntry[] {
  const event = { kind: 'tool_result', tool: 'artifact', state: 'completed' } as const;
  const [call, card] = rows as [TranscriptEntry, TranscriptEntry];
  return [
    { ...call, toolEvent: event, toolDelivery: true },
    { ...card, toolEvent: { ...event, artifactDeleted: true } },
  ];
}
const lines = () => log().textContent.split('Text deleted').length - 1;

test('delete asks first, then the text closes and one quiet line stays in place of its card', async () => {
  const app = fakes();
  app.artifacts[id(1)] = artifact(1);
  app.artifacts[id(2)] = artifact(2, { state: 'closed' });
  app.histories[conversationId(1)] = opened(1);
  await render(app);
  await report(app, artifact(1));
  expect(position()).toContain('of 2');

  await click('Delete text');
  expect(question()?.textContent).toContain('Delete text?');
  expect(question()?.textContent).toContain('“Draft 1” is removed permanently.');
  await answer('Cancel');
  expect(question()).toBeNull();
  expect(app.log).not.toContain('artifact delete');
  expect(panel()).not.toBeNull();

  await click('Delete text');
  await push(() =>
    question()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(question()).toBeNull();
  expect(app.log).not.toContain('artifact close');

  await click('Delete text');
  await answer('Delete');
  expect(app.log).toContain('artifact delete');
  for (const row of removed(opened(1))) await push(() => app.events().event(spoken(row)));
  await deleted(app, 1);
  expect(panel()).toBeNull();
  expect(lines()).toBe(1);
  expect(log().textContent).not.toContain('Draft 1');
  expect(card()).toBeUndefined();
  expect(named('Texts and files, 1 in this conversation')).toBeDefined();
});

test('a refused delete says so and keeps the text', async () => {
  const app = fakes();
  app.artifacts[id(1)] = artifact(1);
  app.fail = new Set(['artifact delete']);
  await render(app);
  await report(app, artifact(1));
  await click('Delete text');
  await answer('Delete');
  expect(panel()?.textContent).toContain('Couldn’t delete the text.');
  // Another text is not the deleted one.
  await deleted(app, 2);
  expect(panel()?.textContent).toContain('Draft 1');
});

test('a viewed conversation is read again after its text was deleted, as it gets no events', async () => {
  const app = fakes();
  const own = artifact(2, {}, 2);
  app.artifacts[id(2)] = own;
  const window = app.ports.api.window.bind(app.ports.api);
  app.ports.api.window = async (target, read, signal) => ({
    ...(await window(target, read, signal)),
    ...(app.artifacts[id(2)] ? { artifact: own } : {}),
  });
  await render(app, `/c/${conversationId(2)}`);
  await report(app);
  expect(panel()?.textContent).toContain('Draft 2');
  await click('Delete text');
  await answer('Delete');
  expect(panel()).toBeNull();
  expect(named('Texts and files, None yet')).toBeDefined();
});

test('a removal wins over every older copy of its entry, in the history and from the stream', () => {
  const rows = opened(1);
  const conversation = conversationId(1);
  const live = (list: TranscriptEntry[]) =>
    Object.fromEntries(list.map((row) => [row.sequence, row]));
  // The history was read before the deletion, or again after a reconnect without its events.
  for (const [history, stream] of [
    [rows, removed(rows)],
    [removed(rows), rows],
  ] as const) {
    const items = threadItems(history, live(stream), conversation);
    expect(items.map(({ toolEvent }) => toolEvent?.artifactDeleted)).toEqual([true]);
  }
});

test('a deletion keeps its line when its card came after the history was read', () => {
  const conversation = conversationId(1);
  const read = [entry(1, 1, 'user', 'Write it down')];
  const window = { id: conversation, entries: read, failed: false, target: undefined };
  const rows = removed(opened(1)).map((row) => [row.sequence, row] as const);
  const live = liveEntries(
    { ...window, older: undefined, newer: undefined },
    Object.fromEntries(rows),
  );
  const items = threadItems(read, live, conversation);
  expect(items.map(({ toolEvent }) => toolEvent?.artifactDeleted)).toEqual([undefined, true]);
});

test('a window away from the end takes only the removals of its own entries', () => {
  const rows = opened(1);
  const later = entry(1, 9, 'assistant', 'Later');
  const stream = Object.fromEntries([...removed(rows), later].map((row) => [row.sequence, row]));
  const window = { id: conversationId(1), entries: rows, failed: false, target: undefined };
  const sequences = (newer: number | undefined) =>
    Object.keys(liveEntries({ ...window, older: undefined, newer }, stream));
  expect(sequences(5)).toEqual(['3', '4']);
  expect(sequences(undefined)).toEqual(['3', '4', '9']);
});

test('a deletion elsewhere closes the text of a viewed conversation that is not selected', async () => {
  const app = fakes();
  app.artifacts[id(2)] = artifact(2, {}, 2);
  const window = app.ports.api.window.bind(app.ports.api);
  app.ports.api.window = async (target, read, signal) => {
    const own = app.artifacts[id(2)];
    return {
      ...(await window(target, read, signal)),
      ...(target === conversationId(2) && own ? { artifact: own } : {}),
    };
  };
  await render(app, `/c/${conversationId(2)}`);
  await report(app);
  expect(panel()?.textContent).toContain('Draft 2');
  delete app.artifacts[id(2)];
  await push(() =>
    app.events().event({
      ...record(artifact(2)),
      type: 'artifact.deleted',
      sessionId: session(2) as Artifact['sessionId'],
      data: { id: id(2), by: 'client' },
    }),
  );
  expect(panel()).toBeNull();
});

test('a deletion elsewhere keeps the loaded older pages and puts its line into them', async () => {
  const app = fakes();
  const rows = opened(2);
  const later = Array.from({ length: 80 }, (_, n) => entry(2, n + 10, 'user', `Turn ${n + 1}.`));
  app.histories[conversationId(2)] = [...rows, ...later];
  await render(app, `/c/${conversationId(2)}`);
  await report(app);
  expect(card()).toBeUndefined();
  await click('Earlier messages');
  expect(card()).toBeDefined();
  app.histories[conversationId(2)] = [...removed(rows), ...later];
  await push(() =>
    app.events().event({
      ...record(artifact(1)),
      type: 'artifact.deleted',
      sessionId: session(2) as Artifact['sessionId'],
      data: { id: id(1), by: 'client' },
    }),
  );
  expect(card()).toBeUndefined();
  expect(lines()).toBe(1);
  expect(log().textContent).toContain('Turn 1.');
});
