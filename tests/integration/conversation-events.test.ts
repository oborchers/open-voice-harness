import { afterEach, expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import type { Event, SessionId } from '@ovh/core/contracts';
import { httpApi } from '../../apps/web/platform/api';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/** A runtime and what another browser of the working folder is told about each write. */
function browsers() {
  const options = workspace();
  const app = startTestRuntime(options);
  cleanup.push(() => app.close());
  const { store } = app;
  const { cwd } = options;
  const selected = () => store.conversations.selected(cwd)!;
  async function send(method: string, path: string, body?: unknown, key?: string) {
    const response = await fetch(new URL('/v1/conversations' + path, app.url), {
      method,
      headers: { 'Idempotency-Key': key ?? crypto.randomUUID() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { id: number; conversation: { id: string } };
  }
  /** The list events a stream delivers for the writes in `work`. */
  async function told(work: () => unknown): Promise<string[]> {
    const mark = store.watermark();
    await work();
    store.recordEvent(selected(), 'test.end', {});
    const abort = new AbortController();
    const response = await fetch(new URL('/v1/events', app.url), {
      headers: { 'Last-Event-ID': String(mark) },
      signal: abort.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('"test.end"')) text += decoder.decode((await reader.read()).value);
    abort.abort();
    return text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => (JSON.parse(line.slice(6)) as Event).type)
      .filter((type) => type === 'conversations.changed' || type === 'conversation.title');
  }
  /** One event for the first request, none for its repetition with the same key. */
  async function once(
    method: string,
    path: string,
    body?: unknown,
    type = 'conversations.changed',
  ) {
    const key = crypto.randomUUID();
    let result: Awaited<ReturnType<typeof send>> | undefined;
    expect(await told(async () => (result = await send(method, path, body, key)))).toEqual([type]);
    expect(await told(() => send(method, path, body, key))).toEqual([]);
    return result!;
  }
  return { store, cwd, url: app.url, selected, send, told, once };
}

test('every list change reaches other browsers exactly once', async () => {
  const { store, cwd, send, told, once } = browsers();
  const first = store.conversations.selected(cwd)!;
  const other = store.create(cwd).id;
  const path = (id: SessionId) => '/' + conversationId(id);

  await once('PATCH', path(first) + '/organization', { pinned: true });
  await once('PATCH', path(first) + '/organization', { archived: true });
  await once('PATCH', path(first), { title: 'Travel plans' }, 'conversation.title');
  const folder = await once('POST', '/folders', { name: 'Work' });
  await once('PATCH', `/folders/${folder.id}`, { name: 'Trips' });
  await once('PUT', path(first) + '/folder', { folderId: folder.id });
  await once('PUT', path(first) + '/folder', { folderId: null });
  await once('DELETE', `/folders/${folder.id}`);
  await once('POST', '');
  // Deleting a background conversation and the selected one both report once.
  await once('DELETE', path(other));
  await once('DELETE', path(store.conversations.selected(cwd)!));
  // Asking for the unused conversation that is already there changes nothing.
  await send('POST', '?reuseEmpty=true');
  expect(await told(() => send('POST', '?reuseEmpty=true'))).toEqual([]);
});

test('a repeated request leaves a later change of another browser alone', async () => {
  const { store, cwd, send, told } = browsers();
  const id = conversationId(store.conversations.selected(cwd)!);
  const folder = (await send('POST', '/folders', { name: 'Work' })).id;
  const changes: [string, string, unknown, unknown][] = [
    ['PATCH', `/${id}/organization`, { pinned: true }, { pinned: false }],
    ['PUT', `/${id}/folder`, { folderId: folder }, { folderId: null }],
    ['PATCH', `/${id}`, { title: 'Travel plans' }, { title: 'Expedition' }],
    ['PATCH', `/folders/${folder}`, { name: 'Trips' }, { name: 'Journeys' }],
  ];
  for (const [method, path, first, later] of changes) {
    const key = crypto.randomUUID();
    await send(method, path, first, key);
    await send(method, path, later);
    const stored = () => [
      store.conversations.get(cwd, id),
      store.conversations.folders.get(cwd, folder),
    ];
    const kept = stored();
    expect(await told(() => send(method, path, first, key))).toEqual([]);
    expect(stored()).toEqual(kept);
  }
});

test('a request without an effect reports nothing, with a new key or none', async () => {
  const { store, cwd, url, send, told } = browsers();
  const id = conversationId(store.conversations.selected(cwd)!);
  const folder = (await send('POST', '/folders', { name: 'Work' })).id;
  const changes: [string, string, unknown][] = [
    ['PATCH', `/${id}/organization`, { pinned: true }],
    ['PUT', `/${id}/folder`, { folderId: folder }],
    ['PATCH', `/${id}`, { title: 'Travel plans' }],
    ['PATCH', `/folders/${folder}`, { name: 'Trips' }],
  ];
  for (const [method, path, body] of changes) {
    await send(method, path, body);
    expect(await told(() => send(method, path, body))).toEqual([]);
    // A client without a key is still accepted.
    const bare = await fetch(new URL('/v1/conversations' + path, url), {
      method,
      body: JSON.stringify(body),
    });
    expect(bare.status).toBe(200);
  }
  const unknown = await fetch(new URL(`/v1/conversations/folders/${folder}`, url), {
    method: 'PUT',
    headers: { 'Idempotency-Key': 'unknown' },
  });
  expect(unknown.status).toBe(404);
});

test('the opening title reaches the list without a title model', async () => {
  const { store, url, selected, told } = browsers();
  const id = selected();
  const say = (role: 'user' | 'assistant', text: string) => () =>
    store.transcript(id, { role, text, origin: 'typed', hearing: 'received' });

  expect(await told(say('user', 'Plan the trip to Lisbon'))).toEqual(['conversations.changed']);
  expect(await told(say('assistant', 'Which week?'))).toEqual([]);
  expect(await told(say('user', 'The first one'))).toEqual([]);
  // The heading reads that title by ID through the browser's adapter.
  const api = httpApi(((path: string, init?: RequestInit) =>
    fetch(new URL(path, url), init)) as typeof fetch);
  expect((await api.conversation(conversationId(id))).title).toBe('Plan the trip to Lisbon');
});
