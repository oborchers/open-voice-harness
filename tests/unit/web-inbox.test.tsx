import { httpApi } from '../../apps/web/platform/api';
import { connectEvents } from '../../apps/web/platform/events';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type {
  Conversation,
  InboxNotice,
  InboxPage,
  InboxQuestion,
  InboxResult,
  InboxStatus,
  TranscriptEntry,
} from '@ovh/core/contracts';
import { registerDom, unregisterDom } from './web-dom';
import { conversationId, entry, fakes, inboxStatus, session, snapshot } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
let unmount = () => {};
afterEach(async () => {
  await act(() => {
    unmount();
    return Promise.resolve();
  });
  document.body.innerHTML = '';
});

const time = '2026-12-15T12:00:00.000Z';
const old: InboxNotice = {
  id: parseId('msg', 'msg_00000000000000000000000001'),
  kind: 'notice',
  preview: 'Berlin',
  source: 'Desk',
  sourceRef: 'source_a87ef9adbca8fb097c59da014b8906e7',
  origin: { conversationId: conversationId(1), title: 'Planning', createdAt: time },
  validity: 'superseded',
  delivery: 'handed_off',
  time,
};
const current: InboxNotice = {
  ...old,
  id: parseId('msg', 'msg_00000000000000000000000002'),
  preview: 'Borken',
  validity: 'current',
  delivery: 'accepted',
};
const deleted: InboxNotice = {
  ...old,
  id: parseId('msg', 'msg_00000000000000000000000003'),
  preview: 'Bremen',
  sourceRef: 'source_b39cf065ac824f46ad7a12267aa0709e',
  origin: { ...old.origin, conversationId: conversationId(2) },
};

async function settle() {
  for (let n = 0; n < 3; n++) await act(() => Bun.sleep(1));
}

async function push(work: () => void) {
  await act(() => {
    work();
    return Promise.resolve();
  });
  await settle();
}

async function render(f: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(() => {
    const root = mountApp(document, f.ports);
    unmount = () => root.unmount();
    return Promise.resolve();
  });
  await settle();
}
function button(text: string, within: ParentNode = document) {
  const node = [...within.querySelectorAll('button')].find((item) =>
    (item.getAttribute('aria-label') ?? item.textContent).includes(text),
  );
  if (!node) throw new Error(`Missing button: ${text}`);
  return node;
}
async function press(text: string, within?: ParentNode) {
  const target = button(text, within);
  await act(() => {
    target.focus();
    if (target.getAttribute('role') === 'tab')
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    else target.click();
    return Promise.resolve();
  });
  await settle();
}

test('loads inbox details on demand and returns keyboard focus when tidying one notice', async () => {
  const app = fakes();
  const actions: string[] = [];
  let removed = false;
  app.ports.api.inbox = {
    ...app.ports.api.inbox,
    list(kind, _view, cursor) {
      actions.push(`list:${kind}:${cursor ?? 'first'}`);
      return Promise.resolve(
        cursor
          ? { items: [deleted] }
          : { items: removed ? [current] : [current, old], nextCursor: 'next' },
      );
    },
    detail(id, offset) {
      const match = [current, old, deleted].find((item) => item.id === id)!;
      actions.push(`detail:${match.preview}:${offset}`);
      return Promise.resolve(
        id === deleted.id ? null : { item: match, text: `${match.preview}, full text` },
      );
    },
    hide(id) {
      expect(id).toBe(old.id);
      actions.push('hide:Berlin');
      removed = true;
      return Promise.resolve();
    },
  };
  await render(app);
  expect(actions).toEqual([]);
  await press('Inbox');
  expect(actions).toEqual(['list:notice:first']);
  expect(button('Borken').textContent).toContain('Model accepted it');
  expect(button('Berlin').textContent).not.toContain('Model accepted it');
  await press('Borken');
  expect(document.body.textContent).not.toContain('Remove from inbox');
  await press('Borken');
  await press('Berlin');
  expect(document.body.textContent).toContain(old.sourceRef!);
  await press('Remove from inbox');
  expect(document.body.textContent).not.toContain('Berlin');
  expect(document.activeElement).toBe(button('Borken'));
  await press('Load more');
  expect(document.activeElement).toBe(button('Bremen'));
  await press('Bremen');
  expect(document.body.textContent).toContain('The original item is no longer available.');
  expect(document.body.textContent).not.toContain('View conversation');
  await press('Close inbox');
  expect(document.activeElement).toBe(button('Inbox'));
  expect(actions).toEqual([
    'list:notice:first',
    'detail:Borken:0',
    'detail:Berlin:0',
    'hide:Berlin',
    'list:notice:first',
    'list:notice:next',
    'detail:Bremen:0',
  ]);
});

test('each of two identical inbox outcomes focuses its own transcript entry', async () => {
  const app = fakes();
  const conversation: Conversation = {
    id: conversationId(1),
    sessionId: parseId('ses', session(1)),
    title: 'Planning',
    createdAt: time,
    lastActivityAt: time,
  };
  const makeResult = (sequence: number): InboxResult => ({
    kind: 'result',
    id: parseId('task', `task_${String(sequence).padStart(26, '0')}`),
    origin: { ...old.origin, sequence },
    source: 'Worker',
    time,
    preview: 'The report was saved.',
    subject: 'Save the report',
    state: 'completed',
  });
  const results = [makeResult(13), makeResult(14)];
  const entries = results.map((item): TranscriptEntry => ({
    ...entry(1, item.origin.sequence!, 'agent', item.preview),
    taskId: parseId('task', item.id),
    toolEvent: {
      kind: 'agent_result',
      tool: 'agent_submit',
      source: item.source,
      state: 'completed',
    },
  }));
  app.ports.api.view = () => Promise.resolve({ conversation, entries });
  app.ports.api.inbox.list = (kind) => Promise.resolve({ items: kind === 'result' ? results : [] });
  app.ports.api.inbox.detail = (id) => {
    const item = results.find((result) => result.id === id)!;
    return Promise.resolve({ item, text: item.preview });
  };

  await render(app);
  for (const sequence of [13, 14]) {
    await press('Inbox');
    await press('Results');
    await press(`Entry ${sequence}`);
    await press('View result in conversation');
    expect(document.activeElement).toBe(document.querySelector(`#tool-${sequence} summary`));
  }
});

test('inbox retries offline lists, long details and cleanup without discarding the notice', async () => {
  const app = fakes();
  const notice: InboxNotice = {
    ...old,
    sharedTopic: 'location',
    expiresAt: time,
    taskId: parseId('task', 'task_00000000000000000000000001'),
    taskTitle: 'Plan the route',
  };
  let fetched = 0;
  let read = 0;
  let writes = 0;
  app.ports.api.inbox = {
    ...app.ports.api.inbox,
    list() {
      if (++fetched === 1) return Promise.reject(Error('Offline'));
      return Promise.resolve({ items: writes >= 2 ? [] : [notice] });
    },
    detail(_id, offset) {
      if (++read === 1) return Promise.reject(Error('Offline'));
      return Promise.resolve(
        offset
          ? { item: notice, text: ' the full notice.' }
          : { item: notice, text: 'Start of', nextOffset: 8 },
      );
    },
    hide() {
      return ++writes === 1 ? Promise.reject(Error('Offline')) : Promise.resolve();
    },
  };
  await render(app);
  await press('Inbox');
  expect(document.body.textContent).toContain('Could not load inbox items.');
  await press('Try again');
  await press('Berlin');
  expect(document.body.textContent).toContain('Could not load details.');
  await press('Try again');
  await press('Read more');
  expect(document.body.textContent).toContain('Start of the full notice.');
  expect(document.body.textContent).toContain('Plan the route');
  expect(document.body.textContent).toContain('Sent to the model');
  await press('Remove from inbox');
  expect(document.body.textContent).toContain('Could not remove the notice.');
  expect(document.body.textContent).toContain('Berlin');
  await press('Remove from inbox');
  expect(document.body.textContent).toContain('No new notices.');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Inbox items');
  await act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    return Promise.resolve();
  });
  expect(document.activeElement).toBe(button('Inbox'));
});

test('open questions show their options and model handoff without offering cleanup', async () => {
  const app = fakes();
  const question: InboxQuestion = {
    kind: 'question',
    id: current.id,
    source: 'Desk',
    taskId: parseId('task', 'task_00000000000000000000000003'),
    delivery: 'accepted',
    origin: current.origin,
    preview: 'Which branch?',
    time,
  };
  app.ports.api.inbox.list = (kind) =>
    Promise.resolve({ items: kind === 'question' ? [question] : [] });
  app.ports.api.inbox.detail = () =>
    Promise.resolve({
      item: question,
      text: 'Which branch?',
      optionLabels: ['Release branch'],
    });
  await render(app);
  await press('Inbox');
  await press('Questions');
  expect(button('Which branch?').textContent).toContain('Open question');
  await press('Which branch?');
  expect(document.body.textContent).toContain('Release branch');
  expect(document.body.textContent).toContain('Accepted by the model');
  expect(document.body.textContent).not.toContain('Remove from inbox');
});

test('closing the narrow inbox aborts its pending read and restores the opener', async () => {
  const app = fakes();
  const { narrowQuery } = await import('../../apps/web/platform/browser');
  app.env.queries.add(narrowQuery);
  const pending = Promise.withResolvers<{ items: InboxNotice[] }>();
  let request: AbortSignal | undefined;
  app.ports.api.inbox.list = (_kind, _view, _cursor, signal) => {
    request = signal;
    return pending.promise;
  };

  await render(app);
  await act(async () => {
    button('More').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  await settle();
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
      .find((item) => item.textContent.includes('Inbox'))!
      .click();
    await Promise.resolve();
  });
  await settle();
  expect(document.querySelector('[role=dialog]')).not.toBeNull();
  expect(request?.aborted).toBe(false);
  await press('Back');
  expect(request?.aborted).toBe(true);
  await act(async () => {
    pending.resolve({ items: [old] });
    await pending.promise;
  });
  await settle();
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(document.activeElement).toBe(button('More'));
  expect(document.body.textContent).not.toContain('Berlin');
});

test('after removing a whole page of notices the next page remains reachable', async () => {
  const app = fakes();
  const items = Array.from({ length: 5 }, (_, i): InboxNotice => ({
    ...old,
    id: parseId('msg', `msg_${String(i + 10).padStart(26, '0')}`),
    preview: `Old location ${i + 1}`,
  }));
  const hidden = new Set<string>();
  app.ports.api.inbox.list = (_kind, _view, cursor) =>
    Promise.resolve(
      cursor
        ? { items: [current] }
        : { items: items.filter((item) => !hidden.has(item.id)), nextCursor: 'another-page' },
    );
  app.ports.api.inbox.detail = (id) => {
    const item = items.find((notice) => notice.id === id)!;
    return Promise.resolve({ item, text: item.preview });
  };
  app.ports.api.inbox.hide = (id) => {
    hidden.add(id);
    return Promise.resolve();
  };
  await render(app);
  await press('Inbox');
  for (const item of items) {
    await press(item.preview);
    await press('Remove from inbox');
  }
  expect(document.body.textContent).not.toContain('No notices in the inbox.');
  expect(document.activeElement).toBe(button('Load more'));
  await press('Load more');
  expect(document.activeElement).toBe(button('Borken'));
});

test.each([
  ['expired', 'Expired notice'],
  ['superseded', 'Replaced notice'],
] as const)(
  'an already listed notice shows the %s status from its loaded detail',
  async (validity, label) => {
    const app = fakes();
    let requests = 0;
    app.ports.api.inbox.list = () => Promise.resolve({ items: [current] });
    app.ports.api.inbox.detail = () => {
      requests++;
      return Promise.resolve({ item: { ...current, validity }, text: current.preview });
    };
    await render(app);
    await press('Inbox');
    expect(button('Borken').textContent).toContain('Current notice');
    await press('Borken');
    expect(button('Borken').textContent).toContain(label);
    expect(button('Borken').textContent).not.toContain('Current notice');
    expect(button('Remove from inbox')).toBeDefined();
    await press('Borken');
    expect(button('Borken').textContent).toContain(label);
    expect(requests).toBe(1);
  },
);

test('inbox labels the owner of the current call among equally named conversations', async () => {
  const app = fakes();
  app.ports.api.callStatus = () =>
    Promise.resolve({
      call: {
        id: 'existing-fixture-call',
        conversationId: conversationId(2),
        title: 'Planning',
        state: 'ready',
        durationSeconds: 30,
      },
    });
  app.ports.api.inbox.list = () => Promise.resolve({ items: [current, deleted] });
  await render(app);
  await press('Inbox');
  expect(button('Borken').textContent).not.toContain('Current call');
  expect(button('Bremen').textContent).toContain('Current call');
});

test('personal read status follows server changes while the detail stays open or folded', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  const writes: string[] = [];
  let counts = 0;
  app.ports.api.inbox.list = () => Promise.resolve({ items: [{ ...live }] });
  app.ports.api.inbox.detail = () => Promise.resolve({ item: { ...live }, text: live.preview });
  app.ports.api.inbox.status = () => {
    counts++;
    return Promise.resolve(inboxStatus(live.readState === 'unread' ? 1 : 0));
  };
  app.ports.api.inbox.setRead = (_item, readState) => {
    writes.push(readState);
    live = { ...live, readState };
    return Promise.resolve(live);
  };
  const recover = async () => {
    await push(() => app.events().reconnected?.());
    await settle();
  };
  await render(app);
  await press('Inbox');
  expect(writes).toEqual([]);
  expect(button('Borken').textContent).not.toContain('Moved to');
  await press('Borken');
  expect(writes).toEqual(['read']);
  expect(button('Borken').textContent).toContain('Moved to Read');
  expect(button('Mark as unread')).toBeDefined();
  live = { ...live, readState: 'unread' };
  await recover();
  expect(button('Borken').textContent).not.toContain('Moved to');
  expect(writes).toEqual(['read']);
  expect(button('Mark as read')).toBeDefined();
  await press('Borken');
  live = { ...live, validity: 'superseded' };
  await recover();
  expect(button('Borken').textContent).toContain('Replaced notice');
  const before = counts;
  await push(() => app.env.refreshPage());
  await settle();
  expect(counts).toBe(before + 1);
  await settle();
  expect(counts).toBe(before + 1);
});

test('a failed report or preference write never clears the unread indicator', async () => {
  const app = fakes();
  const live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  let details = 0;
  let writes = 0;
  app.ports.api.inbox.list = () => Promise.resolve({ items: [live] });
  app.ports.api.inbox.detail = () =>
    ++details === 1
      ? Promise.reject(Error('offline'))
      : Promise.resolve({ item: live, text: live.preview });
  app.ports.api.inbox.setRead = () => {
    writes++;
    return Promise.reject(Error('offline'));
  };
  app.ports.api.inbox.readAll = () => Promise.reject(Error('offline'));
  await render(app);
  await press('Inbox');
  await press('Borken');
  expect(writes).toBe(0);
  await press('Try again');
  expect(writes).toBe(1);
  expect(button('Borken').textContent).not.toContain('Moved to');
  // The report of what was seen waits in the background. Only a press says that it failed.
  expect(document.body.textContent).not.toContain('Could not save read status.');
  await press('Mark as read');
  expect(writes).toBe(2);
  expect(button('Borken').textContent).not.toContain('Moved to');
  expect(document.body.textContent).toContain('Could not save read status.');
  await press('Mark all as read');
  expect(document.body.textContent).toContain('Could not mark all as read.');
  expect(button('Borken').textContent).not.toContain('Moved to');
});

test.each([false, true])(
  'different result revisions never splice detail pages (delayed: %s)',
  async (delayed) => {
    const app = fakes();
    let live: InboxResult = {
      kind: 'result',
      id: parseId('task', 'task_00000000000000000000000012'),
      origin: { ...old.origin, sequence: 11 },
      source: 'Worker',
      time,
      preview: 'Checking',
      subject: 'Report',
      state: 'unknown',
      readState: 'read',
      readRevision: 11,
    };
    const newer: InboxResult = {
      ...live,
      readRevision: 14,
      origin: { ...old.origin, sequence: 14 },
      state: 'completed',
      preview: 'Completed',
      readState: 'unread',
    };
    const tail = Promise.withResolvers<{ item: InboxResult; text: string }>();
    app.ports.api.inbox.list = () => Promise.resolve({ items: [live] });
    app.ports.api.inbox.detail = (_id, offset) =>
      offset ? tail.promise : Promise.resolve({ item: live, text: 'Nothing was', nextOffset: 11 });
    await render(app);
    await press('Inbox');
    await press('Results');
    await press('Checking');
    await press('Read more');
    if (delayed) {
      live = newer;
      await push(() => app.events().reconnected?.());
      await settle();
    }
    await push(() => tail.resolve({ item: newer, text: ' published.' }));
    await settle();
    expect(document.body.textContent).not.toContain('Nothing was published.');
    expect(document.body.textContent).not.toContain(' published.');
    expect(document.body.textContent).toContain('Close and reopen');
    expect(
      [...document.querySelectorAll('button')].some((item) => item.textContent === 'Read more'),
    ).toBe(false);
  },
);
test('a late notice distinguishes the time it arrived from the start of its original conversation', async () => {
  const app = fakes();
  const originTime = '2026-12-11T09:32:00.000Z';
  const notice = {
    ...old,
    preview: 'The result is ready',
    validity: 'current' as const,
    origin: { ...old.origin, title: 'New conversation', untitled: true, createdAt: originTime },
  };
  let reads = 0;
  app.ports.api.inbox = {
    ...app.ports.api.inbox,
    list: () => Promise.resolve({ items: [notice] }),
    detail: () => {
      reads++;
      return Promise.resolve({ item: notice, text: notice.preview });
    },
    hide: () => Promise.reject(new Error('Unexpected cleanup')),
  };
  await render(app);
  await press('Inbox');
  const label = button(notice.preview);
  expect(reads).toBe(0);
  expect(label.textContent).not.toContain('Model accepted it');
  const times = Array.from(label.querySelectorAll('time'), (t) => t.getAttribute('datetime'));
  expect(times).toContain(time);
  expect(times).toContain(originTime);
  expect(label.textContent).toContain('Untitled conversation');
  expect(label.textContent).not.toContain('New conversation');
  expect(label.textContent).not.toContain(notice.origin.conversationId);
  expect(label.textContent).not.toContain(notice.sourceRef!);
});

test('equal names and nearby starts remain distinct without technical labels', async () => {
  const app = fakes();
  const items = [current, deleted].map((item, index) => ({
    ...item,
    origin: {
      ...item.origin,
      title: 'New conversation',
      untitled: false,
      createdAt: `2026-12-11T09:32:00.00${index + 1}Z`,
    },
  }));
  app.ports.api.inbox.list = () => Promise.resolve({ items });
  await render(app);
  await press('Inbox');
  const left = button('Borken');
  const right = button('Bremen');
  expect(left.textContent).toContain('Conversation: New conversation');
  expect(left.textContent).not.toContain('Untitled');
  const starts = [left, right].map((row) => row.querySelectorAll('time')[1]!.textContent);
  expect(starts[0]).not.toBe(starts[1]);
});

test('only near collisions require additional time digits on later pages', async () => {
  const app = fakes();
  const a = { ...current, origin: { ...current.origin, createdAt: '2026-12-10T09:32:11.441Z' } };
  const b = { ...deleted, origin: { ...deleted.origin, createdAt: '2026-12-10T09:32:42.227Z' } };
  const c = {
    ...old,
    origin: {
      ...old.origin,
      conversationId: conversationId(3),
      createdAt: '2026-12-10T09:32:42.219Z',
    },
  };
  let reads = 0;
  app.ports.api.inbox.list = (_, _view, cursor) =>
    Promise.resolve(
      cursor === 'b'
        ? { items: [b], nextCursor: 'c' }
        : cursor === 'c'
          ? { items: [c] }
          : { items: [a], nextCursor: 'b' },
    );
  app.ports.api.inbox.detail = () => {
    reads++;
    throw Error('No details requested');
  };
  await render(app);
  await press('Inbox');
  const date = (v: InboxNotice) => button(v.preview).querySelectorAll('time')[1]!.textContent;
  const display = (v: InboxNotice, style: 'short' | 'medium') =>
    new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: style }).format(
      new Date(v.origin.createdAt),
    );
  expect(date(a)).toBe(display(a, 'short'));
  await press('Load more');
  expect(date(a)).toBe(display(a, 'medium'));
  expect(date(b)).toBe(display(b, 'medium'));
  await press('Load more');
  expect(date(a)).toBe(display(a, 'medium'));
  expect(date(b)).not.toBe(date(c));
  expect(date(c)).toContain('219');
  expect(date(b)).toContain('227');
  expect(reads).toBe(0);
});

test('pagination keeps a detail the reader left open and never marks it read over another device unread', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  const newer: InboxNotice = { ...deleted, readState: 'unread', readRevision: 0 };
  let displaced = false;
  const writes: string[] = [];
  app.ports.api.inbox.list = (_kind, _view, cursor) =>
    Promise.resolve(
      cursor
        ? { items: [{ ...live }] }
        : { items: [displaced ? newer : { ...live }], nextCursor: 'next' },
    );
  app.ports.api.inbox.detail = () => Promise.resolve({ item: { ...live }, text: live.preview });
  app.ports.api.inbox.setRead = (_item, readState) => {
    writes.push(readState);
    live = { ...live, readState };
    return Promise.resolve(live);
  };
  await render(app);
  await press('Inbox');
  await press('Borken');
  expect(writes).toEqual(['read']);
  live = { ...live, readState: 'unread' };
  displaced = true;
  await push(() => app.events().reconnected?.());
  await press('Load more');
  expect(writes).toEqual(['read']);
  // The reader never folded it, so it stays open and nothing marks it read again.
  expect(button('Borken').getAttribute('aria-expanded')).toBe('true');
  expect(button('Borken').textContent).not.toContain('Moved to');
});

test('owner actions use the HTTP adapter and recover failed bulk changes without duplicate writes', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  const firstWrite = Promise.withResolvers<Response>();
  const firstBulk = Promise.withResolvers<Response>();
  const writes: { state: string; revision: number }[] = [];
  const seen: unknown[] = [];
  let bulk = 0;
  const fetcher = ((path: string, init: RequestInit) => {
    expect(init.credentials).toBe('same-origin');
    if (path === '/v1/inbox/status')
      return Promise.resolve(Response.json(inboxStatus(live.readState === 'unread' ? 1 : 0)));
    if (path === '/v1/inbox/read-all') {
      expect(init.method).toBe('POST');
      if (++bulk === 1) return firstBulk.promise;
      live = { ...live, readState: 'read' };
      return Promise.resolve(Response.json(inboxStatus(0)));
    }
    if (path === '/v1/inbox/seen') {
      expect(init.method).toBe('POST');
      seen.push(JSON.parse(init.body as string));
      live = { ...live, readState: 'read' };
      return Promise.resolve(Response.json({ items: [live] }));
    }
    if (path.endsWith('/read-state')) {
      expect(path).toBe(`/v1/inbox/${live.id}/read-state`);
      expect(init.method).toBe('PUT');
      if (typeof init.body !== 'string') throw Error('Read preference must use JSON text');
      const input = JSON.parse(init.body) as {
        readState: 'read' | 'unread';
        readRevision: number;
      };
      writes.push({ state: input.readState, revision: input.readRevision });
      if (writes.length === 1) return firstWrite.promise;
      live = { ...live, readState: input.readState };
      return Promise.resolve(Response.json(live));
    }
    return Promise.resolve(
      Response.json(
        path.includes('?kind=')
          ? { items: [{ ...live }] }
          : { item: { ...live }, text: live.preview },
      ),
    );
  }) as unknown as typeof globalThis.fetch;
  app.ports.api.inbox = httpApi(fetcher, () => 'synthetic-request').inbox;
  await render(app);
  await press('Inbox');
  expect(seen).toEqual([]);
  await press('Borken');
  // Opening it reports what was seen. Only a press sets a choice.
  expect(seen).toEqual([{ items: [{ id: live.id, readRevision: 0 }] }]);
  expect(writes).toEqual([]);
  await press('Mark as unread');
  await press('Saving read status…');
  expect(writes).toEqual([{ state: 'unread', revision: 0 }]);
  live = { ...live, readState: 'unread' };
  await push(() => firstWrite.resolve(Response.json(live)));
  expect(button('Borken').textContent).not.toContain('Moved to');
  await press('Mark as read');
  expect(writes).toEqual([
    { state: 'unread', revision: 0 },
    { state: 'read', revision: 0 },
  ]);
  expect(seen).toHaveLength(1);
  live = { ...live, readState: 'unread' };
  await push(() => app.events().reconnected?.());
  await press('Mark all as read');
  await press('Marking…');
  expect(bulk).toBe(1);
  await push(() => firstBulk.resolve(Response.json({ error: 'Offline' }, { status: 503 })));
  expect(document.body.textContent).toContain('Could not mark all as read.');
  expect(button('Borken').textContent).not.toContain('Moved to');
  await press('Mark all as read');
  expect(bulk).toBe(2);
  expect(button('Borken').textContent).toContain('Moved to Read');
  expect(document.body.textContent).not.toContain('Could not mark all as read.');
  expect(button('Inbox').getAttribute('aria-label')).toBe('Inbox, 0 unread');
});

test('unread count recovers on demand and visibility return while ignoring late replies', async () => {
  const app = fakes();
  const pending = Array.from({ length: 4 }, () => Promise.withResolvers<InboxStatus>());
  const signals: AbortSignal[] = [];
  app.ports.api.inbox.status = (signal) => {
    signals.push(signal);
    return pending[signals.length - 1]?.promise ?? Promise.resolve(inboxStatus(1));
  };
  let visible = false;
  app.env.pageVisible = () => visible;
  await render(app);
  await press('Inbox');
  expect(document.body.textContent).toContain('Loading unread count…');
  await push(() => app.env.refreshPage());
  expect(signals).toHaveLength(1);
  visible = true;
  await push(() => app.env.refreshPage());
  expect(signals[0]?.aborted).toBe(true);
  await push(() => pending[0]!.resolve(inboxStatus(999)));
  expect(document.body.textContent).not.toContain('999');
  await push(() => pending[1]!.reject(Error('Offline')));
  expect(document.body.textContent).toContain('Unread count unavailable.');
  await press('Refresh unread count');
  await push(() => app.env.refreshPage());
  expect(signals[2]?.aborted).toBe(true);
  await push(() => pending[3]!.resolve(inboxStatus(7)));
  expect(document.body.textContent).toContain('7 unread');
  await push(() => pending[2]!.reject(Error('Late failed request')));
  expect(document.body.textContent).not.toContain('Unread count unavailable.');
  expect(button('Inbox').getAttribute('aria-label')).toBe('Inbox, 7 unread');
  await push(() => app.events().reconnected?.());
  expect(button('Inbox').getAttribute('aria-label')).toBe('Inbox, 1 unread');
  await settle();
  expect(signals).toHaveLength(5);
});

test('retrying a failed refresh reads the shown pages again instead of an older page', async () => {
  const app = fakes();
  const calls: string[] = [];
  let failing = false;
  app.ports.api.inbox.list = (_kind, _view, cursor) => {
    calls.push(cursor ?? 'first');
    if (failing && !cursor) {
      failing = false;
      return Promise.reject(Error('offline'));
    }
    return Promise.resolve(
      cursor
        ? { items: [deleted] }
        : {
            items: [calls.length > 2 ? { ...current, preview: 'Aktuell' } : current],
            nextCursor: 'next',
          },
    );
  };
  await render(app);
  await press('Inbox');
  await press('Load more');
  expect(calls).toEqual(['first', 'next']);
  failing = true;
  await push(() => app.events().reconnected?.());
  expect(document.body.textContent).toContain('Could not load inbox items.');
  expect(button('Borken')).toBeDefined();
  expect(button('Bremen')).toBeDefined();
  await press('Try again');
  expect(calls.slice(2)).toEqual(['first', 'first', 'next']);
  expect(calls).not.toContain('third');
  expect(button('Aktuell')).toBeDefined();
  expect(button('Bremen')).toBeDefined();
  expect(document.body.textContent).not.toContain('Could not load');
});

test('a failed older page keeps its own error and retries only that page', async () => {
  const app = fakes();
  const calls: string[] = [];
  let failing = true;
  app.ports.api.inbox.list = (_kind, _view, cursor) => {
    calls.push(cursor ?? 'first');
    if (cursor && failing) {
      failing = false;
      return Promise.reject(Error('offline'));
    }
    return Promise.resolve(
      cursor ? { items: [deleted] } : { items: [current], nextCursor: 'next' },
    );
  };
  await render(app);
  await press('Inbox');
  await press('Load more');
  expect(document.body.textContent).toContain('Could not load more inbox items.');
  await press('Try again');
  expect(calls).toEqual(['first', 'next', 'next']);
  expect(button('Bremen')).toBeDefined();
});

test('a confirmed read status shows at once without waiting for the refreshed list', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  let stalled = false;
  app.ports.api.inbox.list = () =>
    stalled ? new Promise(() => {}) : Promise.resolve({ items: [{ ...live }] });
  app.ports.api.inbox.detail = () => Promise.resolve({ item: { ...live }, text: live.preview });
  app.ports.api.inbox.setRead = (_item, readState) => {
    live = { ...live, readState };
    stalled = true;
    return Promise.resolve(live);
  };
  await render(app);
  await press('Inbox');
  expect(button('Borken').textContent).not.toContain('Moved to');
  await press('Borken');
  expect(button('Borken').textContent).toContain('Moved to Read');
  expect(button('Mark as unread')).toBeDefined();
});

test('a change between the first status answer and the first snapshot appears', async () => {
  const app = fakes();
  let unread = 1;
  let stream: Parameters<Fakes['ports']['subscribe']>[0] | undefined;
  app.ports.subscribe = (consumer) => {
    stream = consumer;
    return () => {};
  };
  app.ports.api.inbox.status = () => Promise.resolve(inboxStatus(unread));
  await render(app);
  expect(button('Inbox').getAttribute('aria-label')).toBe('Inbox, 1 unread');
  unread = 2;
  await push(() => stream!.snapshot(snapshot(1)));
  expect(button('Inbox').getAttribute('aria-label')).toBe('Inbox, 2 unread');
});

test('every new event stream reads the inbox again, whatever its version says', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  app.ports.api.inbox.list = () => Promise.resolve({ items: [{ ...live }] });
  await render(app);
  await press('Inbox');
  expect(button('Borken').textContent).not.toContain('Moved to');
  live = { ...live, readState: 'read' };
  await push(() => app.events().snapshot(snapshot(1)));
  expect(button('Borken').textContent).toContain('Moved to Read');
});

test('a snapshot that replaces an expired position reads the inbox again', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  let reads = 0;
  app.ports.api.inbox.list = () => {
    reads++;
    return Promise.resolve({ items: [{ ...live }] });
  };
  await render(app);
  await press('Inbox');
  const before = reads;
  live = { ...live, readState: 'read' };
  await push(() => app.events().snapshot(snapshot(1), true));
  expect(reads).toBe(before + 1);
  expect(button('Borken').textContent).toContain('Moved to Read');
});

test('a burst of inbox change events reads the shown entries again', async () => {
  const app = fakes();
  let preview = 'Borken';
  app.ports.api.inbox.list = () => Promise.resolve({ items: [{ ...current, preview }] });
  await render(app);
  await press('Inbox');
  preview = 'Aktuell';
  await push(() => {
    app.events().event(changedEvent);
    app.events().event(changedEvent);
  });
  expect(button('Aktuell')).toBeDefined();
});

test('a confirmed read status keeps the loaded detail of the row', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  let stalled = false;
  app.ports.api.inbox.list = () =>
    stalled ? new Promise(() => {}) : Promise.resolve({ items: [{ ...live }] });
  app.ports.api.inbox.detail = () =>
    Promise.resolve({ item: { ...live, validity: 'expired' }, text: live.preview });
  app.ports.api.inbox.setRead = (_item, readState) => {
    live = { ...live, readState };
    stalled = true;
    return Promise.resolve({ ...live, validity: 'expired' });
  };
  await render(app);
  await press('Inbox');
  await press('Borken');
  expect(button('Borken').textContent).toContain('Expired notice');
  expect(button('Borken').textContent).toContain('Moved to Read');
  expect(button('Borken').textContent).not.toContain('Current notice');
});

function statusOf(items: InboxNotice[]): InboxStatus {
  const none = { unread: 0, read: 0 };
  const unread = items.filter(({ readState }) => readState === 'unread').length;
  return {
    unreadCount: unread,
    counts: {
      notice: { unread, read: items.length - unread },
      question: none,
      result: none,
      artifact: none,
    },
  };
}
const rows = () => document.querySelectorAll('ul[aria-label="Inbox items"] > li');

test('New and Read list only what the server filtered and show the counts it reports', async () => {
  const app = fakes();
  const asked: string[] = [];
  let store: InboxNotice[] = [
    { ...current, readState: 'unread', readRevision: 0 },
    { ...old, readState: 'read', readRevision: 0 },
    { ...deleted, readState: 'unknown', readRevision: 0 },
  ];
  app.ports.api.inbox.status = () => Promise.resolve(statusOf(store));
  app.ports.api.inbox.list = (kind, view) => {
    asked.push(`${kind}:${view}`);
    const wanted = view === 'unread' ? ['unread'] : ['read', 'unknown'];
    return Promise.resolve({ items: store.filter(({ readState }) => wanted.includes(readState!)) });
  };
  app.ports.api.inbox.detail = (id) =>
    Promise.resolve({ item: store.find((item) => item.id === id)!, text: 'Details' });
  app.ports.api.inbox.setRead = (item, readState) => {
    store = store.map((entry) => (entry.id === item.id ? { ...entry, readState } : entry));
    return Promise.resolve(store.find((entry) => entry.id === item.id)!);
  };
  await render(app);
  await press('Inbox');
  expect(asked).toEqual(['notice:unread']);
  expect(button('New1')).toBeDefined();
  expect(button('Read2')).toBeDefined();
  expect(button('Notices1')).toBeDefined();
  expect(rows()).toHaveLength(1);
  expect(document.body.textContent).toContain('1 unread');

  await press('Read2');
  expect(asked).toEqual(['notice:unread', 'notice:read']);
  expect(rows()).toHaveLength(2);
  expect(button('Bremen').textContent).toContain('Earlier item');
  expect(button('Berlin').textContent).not.toContain('Earlier item');
  expect(document.body.textContent).not.toContain('Read status unknown');

  // A confirmed change keeps the open entry in place, says where it went, and drops it once folded.
  await press('New1');
  await press('Borken');
  expect(button('Borken').textContent).toContain('Moved to Read');
  expect(button('New0')).toBeDefined();
  expect(button('Read3')).toBeDefined();
  await press('Borken');
  expect(rows()).toHaveLength(0);
  expect(document.body.textContent).toContain('No new notices.');
});

test('another category never shows the previous category rows while it loads or after it fails', async () => {
  const app = fakes();
  const pending = Promise.withResolvers<{ items: InboxNotice[] }>();
  app.ports.api.inbox.status = () => Promise.resolve(inboxStatus(1));
  app.ports.api.inbox.list = (kind) =>
    kind === 'notice'
      ? Promise.resolve({ items: [{ ...current, readState: 'unread', readRevision: 0 }] })
      : pending.promise;
  await render(app);
  await press('Inbox');
  expect(rows()).toHaveLength(1);
  await press('Questions');
  expect(rows()).toHaveLength(0);
  expect(document.body.textContent).not.toContain('Borken');
  await push(() => pending.reject(new Error('Offline')));
  expect(rows()).toHaveLength(0);
  expect(document.body.textContent).toContain('Could not load inbox items.');
  expect(document.body.textContent).not.toContain('Borken');
});

test('folding an entry that moved leaves the list at once, keeps the focus and yields to the server', async () => {
  const app = fakes();
  const other: InboxNotice = { ...old, readState: 'unread', readRevision: 0 };
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  let refresh = Promise.withResolvers<{ items: InboxNotice[] }>();
  let stalled = false;
  app.ports.api.inbox.status = () => Promise.resolve(statusOf([live, other]));
  app.ports.api.inbox.list = () =>
    stalled ? refresh.promise : Promise.resolve({ items: [{ ...live }, other] });
  app.ports.api.inbox.detail = (id) =>
    Promise.resolve({ item: id === live.id ? { ...live } : other, text: 'Details' });
  app.ports.api.inbox.setRead = (_item, readState) => {
    live = { ...live, readState };
    stalled = true;
    return Promise.resolve(live);
  };
  await render(app);
  await press('Inbox');
  await press('Borken');
  expect(button('Borken').textContent).toContain('Moved to Read');
  expect(rows()).toHaveLength(2);
  await press('Borken');
  expect(rows()).toHaveLength(1);
  expect(document.activeElement).toBe(button('Berlin'));
  // The pending refresh lists the entry again as new content, so the server has the last word.
  live = { ...live, readState: 'unread', readRevision: 1 };
  await push(() => refresh.resolve({ items: [{ ...live }, other] }));
  expect(rows()).toHaveLength(2);
  expect(button('Borken').textContent).not.toContain('Moved to');

  // Opening another entry also lets go of a moved one.
  refresh = Promise.withResolvers();
  await press('Borken');
  expect(button('Borken').textContent).toContain('Moved to Read');
  await press('Berlin');
  expect(rows()).toHaveLength(1);
  expect(button('Berlin').getAttribute('aria-expanded')).toBe('true');
});

test('tab counts disappear when the status can no longer be refreshed', async () => {
  const app = fakes();
  let failing = false;
  app.ports.api.inbox.status = () =>
    failing ? Promise.reject(new Error('Offline')) : Promise.resolve(inboxStatus(3));
  await render(app);
  await press('Inbox');
  expect(button('New3')).toBeDefined();
  failing = true;
  await push(() => app.events().reconnected?.());
  expect(document.body.textContent).toContain('Unread count unavailable.');
  expect(() => button('New3')).toThrow();
  expect(button('New')).toBeDefined();
});

const changedEvent = { seq: 9, sessionId: session(1), type: 'inbox.changed', data: {} } as never;

/** Each request answers with what the server held when it was asked, and only when released. */
function held<T>(server: () => T) {
  const waiting: (() => void)[] = [];
  return {
    ask: () => {
      const { promise, resolve } = Promise.withResolvers<T>();
      const answer = server();
      waiting.push(() => resolve(answer));
      return promise;
    },
    /** The newest request answers first; every older answer arrives late. */
    release: () => {
      for (const answer of waiting.splice(0).reverse()) answer();
    },
  };
}

test('a change during the first load of the count and the list is not lost', async () => {
  const app = fakes();
  let unread = 1;
  let items = [old];
  const status = held(() => inboxStatus(unread));
  const list = held<InboxPage>(() => ({ items }));
  app.ports.api.inbox.status = status.ask;
  app.ports.api.inbox.list = list.ask;
  await render(app);
  await press('Inbox');
  unread = 2;
  await push(() => app.events().event(changedEvent));
  await push(status.release);
  expect(document.body.textContent).toContain('2 unread');
  items = [current];
  await push(() => app.events().event(changedEvent));
  await push(list.release);
  await push(status.release);
  expect(button('Borken')).toBeDefined();
  expect(document.body.textContent).not.toContain('Berlin');
});

test('a change during "Load more" is not lost and older pages stay readable', async () => {
  const app = fakes();
  const older = Promise.withResolvers<InboxPage>();
  let preview = 'Borken';
  let asked = 0;
  app.ports.api.inbox.list = (_kind, _view, cursor) => {
    if (!cursor) return Promise.resolve({ items: [{ ...current, preview }], nextCursor: 'next' });
    return ++asked === 1 ? older.promise : Promise.resolve({ items: [deleted] });
  };
  await render(app);
  await press('Inbox');
  await press('Load more');
  preview = 'Aktuell';
  await push(() => app.events().event(changedEvent));
  expect(button('Aktuell')).toBeDefined();
  await push(() => older.resolve({ items: [old] }));
  expect(document.body.textContent).not.toContain('Berlin');
  await press('Load more');
  expect(button('Bremen')).toBeDefined();
});

test('new content is never marked read before the reader reopens the entry', async () => {
  const app = fakes();
  let live: InboxNotice = { ...current, readState: 'unread', readRevision: 0 };
  let text = 'First text';
  const written: (number | undefined)[] = [];
  app.ports.api.inbox.list = () => Promise.resolve({ items: [live] });
  app.ports.api.inbox.detail = () => Promise.resolve({ item: live, text });
  app.ports.api.inbox.setRead = (item, readState) => {
    written.push(item.readRevision);
    live = { ...live, readState };
    return Promise.resolve(live);
  };
  await render(app);
  await press('Inbox');
  await press('Borken');
  live = { ...live, readState: 'unread', readRevision: 1 };
  text = 'Second text';
  await push(() => app.events().reconnected?.());
  expect(document.body.textContent).toContain('First text');
  expect(document.body.textContent).not.toContain('Second text');
  expect(document.body.textContent).toContain('Close and reopen');
  expect(written).toEqual([0]);
  await press('Borken');
  await press('Borken');
  expect(document.body.textContent).toContain('Second text');
  expect(written).toEqual([0, 1]);
});

test.each([401, 403])(
  'a %i from the event stream drops what was read and stops inbox requests',
  async (refusal) => {
    const app = fakes();
    const stream = Promise.withResolvers<void>();
    let requests = 0;
    app.ports.api.inbox.status = () => {
      requests++;
      return Promise.resolve(inboxStatus(1));
    };
    app.ports.api.inbox.list = () => {
      requests++;
      return Promise.resolve({ items: [current] });
    };
    app.ports.subscribe = (consumer) =>
      connectEvents(consumer, {
        fetch: ((path: string) =>
          path === '/v1/session'
            ? Promise.resolve(Response.json(snapshot(1)))
            : stream.promise.then(() => new Response(null, { status: refusal }))) as typeof fetch,
        after: () => () => {},
      });
    await render(app);
    await press('Inbox');
    expect(button('Borken')).toBeDefined();
    await push(() => stream.resolve());
    expect(document.body.textContent).toContain('Sign in again to receive updates.');
    expect(document.body.textContent).not.toContain('Borken');
    expect(() => button('Inbox')).toThrow();
    const before = requests;
    await push(() => app.env.refreshPage());
    expect(requests).toBe(before);
  },
);

/** A second app on the same page. It shares nothing but what the server tells both. */
async function mountBeside(app: Fakes) {
  const root = document.body.appendChild(document.createElement('div'));
  const page = { querySelector: () => root, addEventListener: () => {} } as unknown as Document;
  await act(() => {
    const mounted = mountApp(page, app.ports);
    const previous = unmount;
    unmount = () => {
      previous();
      mounted.unmount();
    };
    return Promise.resolve();
  });
  await settle();
  return root;
}

test('two apps with different answers under the same keys do not mix', async () => {
  const [first, second] = [fakes(), fakes()];
  first.ports.api.inbox.status = () => Promise.resolve(inboxStatus(1));
  first.ports.api.inbox.list = () => Promise.resolve({ items: [current] });
  second.ports.api.inbox.status = () => Promise.resolve(inboxStatus(2));
  second.ports.api.inbox.list = () => Promise.resolve({ items: [old] });
  unmount = () => {};
  const a = await mountBeside(first);
  const b = await mountBeside(second);
  await press('Inbox', a);
  await press('Inbox', b);
  expect(a.textContent).toContain('1 unread');
  expect(a.textContent).toContain('Borken');
  expect(a.textContent).not.toContain('Berlin');
  expect(b.textContent).toContain('2 unread');
  expect(b.textContent).toContain('Berlin');
  expect(b.textContent).not.toContain('Borken');
});

test('two apps agree after read, unread, hide, mark all and reconnect', async () => {
  let store: InboxNotice[] = [
    { ...current, readState: 'unread', readRevision: 0 },
    { ...old, readState: 'unread', readRevision: 0 },
  ];
  const connect = () => {
    const app = fakes();
    app.ports.api.inbox = {
      status: () => Promise.resolve(statusOf(store)),
      list: (_kind, view) =>
        Promise.resolve({ items: store.filter(({ readState }) => readState === view) }),
      detail: (id) =>
        Promise.resolve({ item: store.find((item) => item.id === id)!, text: 'Details' }),
      setRead: (item, readState) => {
        store = store.map((entry) => (entry.id === item.id ? { ...entry, readState } : entry));
        return Promise.resolve(store.find((entry) => entry.id === item.id)!);
      },
      hide: (id) => {
        store = store.filter((item) => item.id !== id);
        return Promise.resolve();
      },
      readAll: () => {
        store = store.map((item) => ({ ...item, readState: 'read' }));
        return Promise.resolve(statusOf(store));
      },
      seen: ({ items }) => {
        const ids = new Set<string>(items.map(({ id }) => id));
        store = store.map((entry) => (ids.has(entry.id) ? { ...entry, readState: 'read' } : entry));
        return Promise.resolve({ items: store.filter(({ id }) => ids.has(id)) });
      },
    };
    return app;
  };
  const [first, second] = [connect(), connect()];
  unmount = () => {};
  const a = await mountBeside(first);
  const b = await mountBeside(second);
  await press('Inbox', a);
  await press('Inbox', b);
  /** The server tells both apps about a change. */
  const told = () =>
    push(() => {
      first.events().event(changedEvent);
      second.events().event(changedEvent);
    });
  const agree = async (unread: number, previews: string[]) => {
    await told();
    for (const root of [a, b]) {
      expect(root.textContent).toContain(`${unread} unread`);
      const shown = [...root.querySelectorAll('ul[aria-label="Inbox items"] > li')];
      expect(shown).toHaveLength(previews.length);
      previews.forEach((preview, index) => expect(shown[index]!.textContent).toContain(preview));
    }
  };
  await agree(2, ['Borken', 'Berlin']);
  await press('Borken', a);
  await press('Borken', a);
  await agree(1, ['Berlin']);
  const inboxOfFirst = () => a.querySelector('aside[aria-label="Inbox"]')!;
  await press('Read', inboxOfFirst());
  await press('Borken', a);
  await press('Mark as unread', a);
  await press('Borken', a);
  await press('New', inboxOfFirst());
  await agree(2, ['Borken', 'Berlin']);
  await press('Berlin', a);
  await press('Mark as unread', a);
  await press('Remove from inbox', a);
  await agree(1, ['Borken']);
  await press('Mark all as read', a);
  await agree(0, []);
  // A change while the second app had no stream reaches it with the next one.
  store = store.map((item) => ({ ...item, readState: 'unread' }));
  await push(() => {
    first.events().reconnected?.();
    second.events().reconnected?.();
  });
  await agree(1, ['Borken']);
});

test('the details of a notice show its files', async () => {
  const app = fakes();
  const reference = `/v1/conversations/${conversationId(1)}/attachments/upl_${'1'.repeat(26)}`;
  app.ports.api.inbox = {
    ...app.ports.api.inbox,
    list: () => Promise.resolve({ items: [current] }),
    detail: () =>
      Promise.resolve({
        item: current,
        text: 'Borken, with a map',
        files: [{ kind: 'image', reference, name: 'map.png', mediaType: 'image/png' }],
      }),
  };
  await render(app);
  await press('Inbox');
  await press('Borken');
  expect(document.body.textContent).toContain('Borken, with a map');
  expect(document.querySelector(`button[aria-label="Open map.png"] img`)?.getAttribute('src')).toBe(
    reference,
  );
});
