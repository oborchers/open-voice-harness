import { afterAll, afterEach, expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { InboxNotice } from '@ovh/core/contracts';
import { registerDom, unregisterDom } from './web-dom';
import { conversationId, entry, fakes, record, spoken, task } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
  sessionStorage.clear();
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}
async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  await settle();
}
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await push(() => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
  });
}
async function press(name: string) {
  const node = [...document.querySelectorAll('button')].find((item) =>
    (item.getAttribute('aria-label') ?? item.textContent).includes(name),
  );
  if (!node) throw new Error(`Missing button: ${name}`);
  await push(() => {
    if (node.getAttribute('role') === 'tab')
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    else node.click();
  });
}
function found(selector: string, within: ParentNode = document): HTMLElement {
  const node = within.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`Missing ${selector}: ${document.body.innerHTML}`);
  return node;
}

const table = '| Name | State |\n| --- | ---: |\n| Alpha | ~~old~~ new |';
const sample = `## Summary

${table}

- [x] done
- [ ] open

It takes ~5 minutes, or ~10 at night. See https://example.com/report

![pixel](https://example.com/p.png)`;

function expectFormatted(root: ParentNode) {
  const region = found('[role=region][aria-label=Table]', root);
  expect(region.tabIndex).toBe(0);
  expect(found('th', region).textContent).toBe('Name');
  expect(found('del', region).textContent).toBe('old');
  // The column alignment is an inline style, so the stylesheet cannot override it.
  expect(found('td:last-child', region).style.textAlign).toBe('right');
  expect(root.querySelectorAll('input[type=checkbox]')).toHaveLength(2);
  expect(found('input:checked', root).hasAttribute('disabled')).toBe(true);
  const link = found('a[href="https://example.com/report"]', root);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  expect(root.querySelectorAll('del')).toHaveLength(1);
  expect(root.querySelector('img')).toBeNull();
}

test('the transcript shows tables, task lists, strikethrough and bare links', async () => {
  const app = fakes();
  await render(app);
  await press('Start conversation');
  await push(() => app.events().event(spoken(entry(1, 3, 'assistant', sample))));
  expectFormatted(found('[role=log]'));
});

test('an answer that arrives word by word ends with the same formatting', async () => {
  const app = fakes([], true);
  await render(app);
  await press('Start conversation');
  const answer = { ...entry(1, 3, 'assistant', ''), responseId: 'first' };
  const log = found('[role=log]');
  const reveal = async (sequence: number, text: string, done: () => boolean) => {
    await push(() => app.events().event(spoken({ ...answer, sequence, text })));
    for (let i = 0; i < 200 && !done(); i++) await push(app.env.tick);
    expect(done()).toBe(true);
  };
  // The table arrives in pieces: the header row alone is not a table yet.
  const head = sample.indexOf('| ---');
  const row = sample.indexOf('| Alpha');
  await reveal(3, sample.slice(0, head), () => log.textContent.includes('State'));
  expect(log.querySelector('table')).toBeNull();
  await reveal(4, sample.slice(head, row), () => log.querySelector('th') !== null);
  expect(log.querySelector('th')).not.toBeNull();
  expect(log.querySelector('td')).toBeNull();
  await reveal(5, sample.slice(row), () => log.textContent.includes('example.com/report'));
  expectFormatted(log);
  expect(log.querySelector('td .word')).not.toBeNull();
});

test('a footnote reference does not turn into a link to a new tab', async () => {
  const app = fakes();
  await render(app);
  await press('Start conversation');
  await push(() =>
    app.events().event(spoken(entry(1, 3, 'assistant', 'Claim[^1]\n\n[^1]: Source'))),
  );
  expect(found('[role=log]').textContent).toContain('Source');
  expect(document.querySelector('[role=log] a')).toBeNull();
});

const notice: InboxNotice = {
  kind: 'notice',
  id: parseId('msg', 'msg_00000000000000000000000001'),
  preview: '## Report\n\n**Ready** to [read](https://example.com) ![chart](https://example.com/c)',
  source: 'Desk',
  sourceRef: 'source_a87ef9adbca8fb097c59da014b8906e7',
  origin: {
    conversationId: conversationId(1),
    title: 'Planning',
    createdAt: '2026-12-15T12:00:00.000Z',
  },
  validity: 'current',
  delivery: 'accepted',
  time: '2026-12-15T12:00:00.000Z',
};

async function openNotice(preview: string, parts: string[]) {
  const app = fakes();
  const item = { ...notice, preview };
  app.ports.api.inbox.list = (kind) => Promise.resolve({ items: kind === 'notice' ? [item] : [] });
  app.ports.api.inbox.detail = (_id, offset) =>
    Promise.resolve({
      item,
      text: parts[offset ?? 0]!,
      ...((offset ?? 0) + 1 < parts.length ? { nextOffset: (offset ?? 0) + 1 } : {}),
    });
  await render(app);
  await press('Inbox');
  const row = found('[aria-label="Inbox items"] button');
  await push(() => row.click());
  return { row, details: found(`#${CSS.escape(row.getAttribute('aria-controls')!)}`) };
}

test('an inbox row previews text without Markdown marks', async () => {
  const { row } = await openNotice(notice.preview, [notice.preview]);
  expect(row.textContent).toContain('Ready to read chart');
  expect(row.textContent).not.toMatch(/[#*\]]/);
  expect(row.querySelector('a, strong, h2, img')).toBeNull();
});

test('inbox details format lists, tables and bold text across loaded parts', async () => {
  const text = `**Result**\n\n- first\n- second\n\n${table}`;
  const cut = text.indexOf('State');
  const { details } = await openNotice('**Result**', [text.slice(0, cut), text.slice(cut)]);
  expect(found('strong', details).textContent).toBe('Result');
  expect(details.querySelectorAll('li')).toHaveLength(2);
  expect(details.querySelector('table')).toBeNull();
  await press('Read more');
  expect(found('[role=region][aria-label=Table] td', details).textContent).toBe('Alpha');
});

test('inbox details format a short text that the row only previews', async () => {
  const { details } = await openNotice('**Done**', ['**Done**']);
  expect(found('strong', details).textContent).toBe('Done');
});

test('inbox details do not repeat a short plain text', async () => {
  const { details } = await openNotice('Borken', ['Borken']);
  expect(details.textContent).not.toContain('Borken');
});

test('inbox details keep the single line breaks of a plain text', async () => {
  const text = 'Build passed\nDeploy waits';
  const { details } = await openNotice(text, [text]);
  expect(found('.markdown p', details).querySelectorAll('br')).toHaveLength(1);
});

test('line breaks in a stored list add no space between its items', async () => {
  const text = '- first\n  continued\n\n- second\n  - nested';
  const { details } = await openNotice('list', [text]);
  expect(found('.markdown', details).querySelectorAll('br')).toHaveLength(1);
});

test('the transcript keeps the Markdown rule for single line breaks', async () => {
  const app = fakes();
  await render(app);
  await press('Start conversation');
  await push(() => app.events().event(spoken(entry(1, 3, 'assistant', 'one\ntwo'))));
  expect(found('[role=log] .markdown').querySelector('br')).toBeNull();
});

test('running task output is formatted like the transcript', async () => {
  const app = fakes();
  await render(app);
  await press('Start conversation');
  const running = task('running');
  await push(() =>
    app.events().event(record({ ...running, data: { ...running.data, output: sample } })),
  );
  await press('Tasks');
  expectFormatted(found('aside[aria-label=Tasks]'));
});

const blocks =
  '```ts\nconst depot = 1;\n\n```\n\n- Item\n\n  ```\n  Desk ──► Depot\n  ```\n\n```\n```';

test('a code block is a card that names its language, copies and enlarges', async () => {
  const app = fakes();
  // The confirmation stays until the test lets its time pass.
  let passed = () => {};
  app.ports.env.later = (work) => {
    passed = work;
    return () => {};
  };
  await render(app);
  await press('Start conversation');
  await push(() => app.events().event(spoken(entry(1, 3, 'assistant', blocks))));
  const cards = [...document.querySelectorAll<HTMLElement>('[role=log] .code-block')];
  expect(cards.map((card) => found('span.truncate', card).textContent)).toEqual([
    'ts',
    'Code',
    'Code',
  ]);
  const press1 = (label: string) =>
    push(() => found(`button[aria-label="${label}"]`, cards[0]).click());

  // The line break that ends a block is not copied, an empty line before it is.
  await press1('Copy code');
  expect(app.env.values.get('clipboard')).toBe('const depot = 1;\n');
  expect(found('[role=status]', cards[0]).textContent).toBe('Copied');
  await push(() => passed());
  expect(found('[role=status]', cards[0]).textContent).toBe('');

  await press1('Enlarge code');
  const dialog = found('[role=dialog]');
  expect(found('pre', dialog).textContent).toBe('const depot = 1;\n');
  expect(document.activeElement).toBe(found('pre', dialog));
  await push(() => found('button[aria-label=Close]', dialog).click());
  expect(document.querySelector('[role=dialog]')).toBeNull();

  await press1('Enlarge code');
  const key = (name: string) =>
    push(() =>
      found('[role=dialog] pre').dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true }),
      ),
    );
  await key('a');
  expect(document.querySelector('[role=dialog]')).not.toBeNull();
  await key('Escape');
  expect(document.querySelector('[role=dialog]')).toBeNull();

  app.ports.env.copy = () => Promise.reject(new Error('denied'));
  await press1('Copy code');
  expect(found('[role=status]', cards[0]).textContent).toBe('Couldn’t copy');
});
