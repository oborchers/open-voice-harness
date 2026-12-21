import { afterAll, afterEach, expect, test } from 'bun:test';
import type { Conversation, ConversationFolder, Event } from '@ovh/core/contracts';
import { conversationPath } from '../../apps/web/platform/paths';
import { registerDom, unregisterDom } from './web-dom';
import { conversationId, fakes, session, snapshot } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const unmount: (() => void)[] = [];
afterEach(async () => {
  await act(() => {
    unmount.splice(0).forEach((work) => work());
    return Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function settle() {
  for (let turn = 0; turn < 5; turn++)
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
}

/** What both browsers read. */
function server() {
  const at = '2026-12-12T13:00:00.000Z';
  const make = (n: number, title: string): Conversation => ({
    id: conversationId(n),
    sessionId: session(n) as Conversation['sessionId'],
    title,
    createdAt: at,
    lastActivityAt: at,
  });
  return {
    conversations: [make(1, 'Import test'), make(2, 'Release notes')],
    /** Stored, but on no loaded page of the list. */
    unlisted: make(3, 'Old expedition'),
    folders: [] as ConversationFolder[],
  };
}

function connect(state: ReturnType<typeof server>): Fakes {
  const app = fakes();
  const find = (id: string) =>
    [...state.conversations, state.unlisted].find((item) => item.id === id)!;
  const { api } = app.ports;
  api.conversations = (_cursor, folderId, archived = false) =>
    Promise.resolve({
      conversations: state.conversations
        .filter((item) => Boolean(item.archived) === archived)
        .filter((item) => folderId === undefined || item.conversationFolder?.id === folderId)
        .map((item) => ({ ...item })),
      selectedId: conversationId(1),
    });
  api.conversation = (id) => Promise.resolve({ ...find(id) });
  api.conversationFolders = () => Promise.resolve({ folders: [...state.folders] });
  api.window = (id) => Promise.resolve({ conversation: { ...find(id) }, entries: [] });
  return app;
}

async function mount(app: Fakes) {
  const root = document.body.appendChild(document.createElement('div'));
  const page = { querySelector: () => root, addEventListener: () => {} } as unknown as Document;
  await act(() => {
    const mounted = mountApp(page, app.ports);
    unmount.push(() => mounted.unmount());
    return Promise.resolve();
  });
  await settle();
  await act(() => {
    app.events().snapshot(snapshot(1));
    return Promise.resolve();
  });
  await settle();
  return root;
}

async function push(work: () => void) {
  await act(() => {
    work();
    return Promise.resolve();
  });
  await settle();
}

const changed = {
  type: 'conversations.changed',
  sessionId: session(1),
  data: {},
} as unknown as Event;
const sidebar = (root: Element) => root.querySelector('nav[aria-label="Conversations"]')!;

async function press(text: string, root: Element) {
  const target = [...sidebar(root).querySelectorAll('button')].find(
    (item) => item.textContent.trim() === text,
  );
  if (!target) throw new Error(`Missing button: ${text}`);
  await push(() => target.click());
}

async function twoBrowsers() {
  const state = server();
  const [a, b] = [connect(state), connect(state)];
  const roots = [await mount(a), await mount(b)];
  /** The server tells both browsers about a change. */
  const told = (event: Event = changed) =>
    push(() => {
      a.events().event(event);
      b.events().event(event);
    });
  return { state, a, b, other: roots[1]!, told };
}

test('archive, delete and folder changes elsewhere reach the other browser', async () => {
  const { state, other, told } = await twoBrowsers();
  const list = () => sidebar(other).textContent;
  expect(list()).toContain('Release notes');

  state.conversations[1]!.archived = true;
  await told();
  expect(list()).not.toContain('Release notes');
  await press('Archive', other);
  expect(list()).toContain('Release notes');
  state.conversations.splice(1, 1);
  await told();
  expect(list()).toContain('No archived conversations.');
  await press('All conversations', other);

  state.folders.push({ id: 1, name: 'Work' });
  await told();
  expect(list()).toContain('Work');
  state.folders[0] = { id: 1, name: 'Trips' };
  state.conversations[0]!.conversationFolder = state.folders[0];
  await told();
  await press('Trips', other);
  expect(list()).toContain('Import test');
  delete state.conversations[0]!.conversationFolder;
  await told();
  expect(list()).toContain('This folder is empty.');
  await press('All conversations', other);
  state.folders.pop();
  await told();
  expect(list()).not.toContain('Trips');
});

test('a change without a stream arrives with the reconnection and with a new snapshot', async () => {
  const { state, b, other } = await twoBrowsers();
  state.conversations[1]!.title = 'Changelog';
  await push(() => b.events().reconnected?.());
  expect(sidebar(other).textContent).toContain('Changelog');
  state.conversations.splice(1, 1);
  await push(() => b.events().snapshot(snapshot(1), true));
  expect(sidebar(other).textContent).not.toContain('Changelog');
});

test('the open conversation keeps the server title outside the loaded pages', async () => {
  const { state, b, other, told } = await twoBrowsers();
  await push(() => b.env.route.go(conversationPath(state.unlisted.id)));
  const heading = () => other.querySelector('h1')!.textContent;
  expect(heading()).toContain('Old expedition');
  state.unlisted.title = 'Expedition report';
  state.unlisted.titleSource = 'manual';
  await told({
    type: 'conversation.title',
    sessionId: session(3),
    data: { ...state.unlisted },
  } as unknown as Event);
  expect(heading()).toContain('Expedition report');
});
