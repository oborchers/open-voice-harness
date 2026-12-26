import { afterAll, afterEach, expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { Artifact, InboxArtifact, InboxStatus } from '@ovh/core/contracts';
import { registerDom, unregisterDom } from './web-dom';
import { conversationId, fakes, session, snapshot } from './web-fakes';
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

async function push(work: () => void = () => {}) {
  await act(() => {
    work();
    return Promise.resolve();
  });
  for (let n = 0; n < 3; n++) await act(() => Bun.sleep(1));
}

const id = parseId('art', 'art_00000000000000000000000001');
const time = '2026-12-12T13:00:00.000Z';
const shown: Artifact = {
  id,
  sessionId: session(1) as Artifact['sessionId'],
  state: 'open',
  data: {
    title: 'Invitation',
    text: 'Come on Saturday.',
    revision: 2,
    changedBy: { kind: 'user' },
    updatedAt: time,
    received: { revision: 1, sender: 'content-agent', time },
  },
};
const listed: InboxArtifact = {
  kind: 'artifact',
  id,
  origin: { conversationId: conversationId(1), title: 'Planning', createdAt: time },
  source: 'content-agent',
  subject: 'Invitation',
  preview: 'Come on Saturday.',
  time,
  readState: 'unread',
  readRevision: 1,
};

function setup() {
  const app = fakes();
  const writes: string[] = [];
  const opened: string[] = [];
  let visible = true;
  let fail = false;
  let entry = listed;
  const status = (): InboxStatus => {
    const none = { unread: 0, read: 0 };
    const unread = entry.readState === 'unread' ? 1 : 0;
    return {
      unreadCount: unread,
      counts: {
        notice: none,
        question: none,
        result: none,
        artifact: { unread, read: 1 - unread },
      },
    };
  };
  app.env.pageVisible = () => visible;
  app.ports.api.inbox.status = () => Promise.resolve(status());
  app.ports.api.inbox.list = (kind, readState) =>
    Promise.resolve({
      items: kind === 'artifact' && entry.readState === readState ? [entry] : [],
    });
  app.ports.api.inbox.setRead = (item, readState) => {
    writes.push(`${readState} ${item.readRevision}`);
    if (fail) return Promise.reject(new Error('offline'));
    entry = { ...entry, readState };
    return Promise.resolve(entry);
  };
  app.ports.api.artifact = (artifact, { action }) => {
    opened.push(`${action} ${artifact}`);
    return Promise.resolve(shown);
  };
  return {
    app,
    writes,
    opened,
    look: (next: boolean) => push(() => ((visible = next), app.env.refreshPage())),
    offline: (next: boolean) => (fail = next),
  };
}

async function render(app: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  app.env.route.replace(`/c/${conversationId(1)}`);
  await push(() => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
  });
}
const report = (app: Fakes) =>
  push(() => app.events().snapshot({ ...snapshot(1), artifact: shown }));

async function press(label: string, role = 'button') {
  const node = [...document.querySelectorAll<HTMLElement>(role)].find((item) =>
    (item.getAttribute('aria-label') ?? item.textContent).includes(label),
  );
  expect(node).toBeDefined();
  await push(() => {
    node!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    node!.click();
  });
}

test('a text in view is reported once it is visible, and again only until the server took it', async () => {
  const s = setup();
  await s.look(false);
  await render(s.app);
  await report(s.app);
  expect(document.body.textContent).toContain('Come on Saturday.');
  expect(s.writes).toEqual([]);
  s.offline(true);
  await s.look(true);
  s.offline(false);
  await s.look(true);
  await s.look(true);
  expect(s.writes).toEqual(['read 1', 'read 1']);
  await s.look(false);
  await s.look(true);
  expect(s.writes).toHaveLength(2);
});

test('a report that failed is sent again after the server came back, without a page change', async () => {
  const s = setup();
  s.offline(true);
  await render(s.app);
  await report(s.app);
  expect(s.writes).toEqual(['read 1']);
  s.offline(false);
  await push(() => s.app.events().reconnected?.());
  expect(s.writes).toEqual(['read 1', 'read 1']);
  await push(() => s.app.events().reconnected?.());
  expect(s.writes).toHaveLength(2);
});

test('an entry opens its text in its conversation and carries its own read control', async () => {
  const s = setup();
  await render(s.app);
  await press('Inbox');
  await press('Texts', '[role="tab"]');
  await press('Mark as read');
  expect(s.writes).toEqual(['read 1']);
  await press('Read', '[role="tab"]');
  await press('Mark as unread');
  expect(s.writes).toEqual(['read 1', 'unread 1']);
  await press('New', '[role="tab"]');
  await press('Invitation');
  expect(s.opened).toEqual([`open ${id}`]);
  expect(document.querySelector('aside[aria-label="Inbox"]')).toBeNull();
});
