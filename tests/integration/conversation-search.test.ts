import { afterEach, expect, test } from 'bun:test';
import { RelayLive } from '../fixtures/relay-live';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { encodeAudio } from '@ovh/core/contracts';
import type {
  AudioPacket,
  ConversationSearchPage,
  ConversationSelection,
  ConversationView,
  SessionId,
  TranscriptInput,
} from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { threadItems } from '../../apps/web/state/thread';
import { startTestRuntime } from '../fixtures/runtime';
import { client } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const base = '/v1/conversations';
type App = ReturnType<typeof startTestRuntime>;
const spoken = { role: 'user', origin: 'voice', hearing: 'received', providerGen: 1 } as const;

function read(app: App, path: string, init?: RequestInit) {
  return fetch(new URL(path, app.url), init);
}

async function body<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

async function search(app: App, query: string, pagination = '') {
  return body<ConversationSearchPage>(
    await read(app, `${base}/search?q=${encodeURIComponent(query)}${pagination}`),
  );
}

function typed(app: App, id: SessionId, text: string) {
  app.store.transcript(id, { role: 'user', origin: 'typed', hearing: 'received', text });
}

async function rename(app: App, id: SessionId, title: string) {
  expect(
    (
      await read(app, `${base}/${conversationId(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      })
    ).status,
  ).toBe(200);
}

async function create(app: App) {
  return (
    await body<ConversationSelection>(
      await read(app, base, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      }),
    )
  ).conversation.sessionId;
}

async function select(app: App, id: SessionId) {
  expect(
    (
      await read(app, `${base}/${conversationId(id)}/resume`, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      })
    ).status,
  ).toBe(200);
}

test('type search finds the early entry of one of five identically named conversations during another call', async () => {
  const options = workspace();
  const app = startTestRuntime(options);
  const recent = app.store.conversations.selected(options.cwd)!;
  try {
    const target = await create(app);
    const siblings = [recent];
    for (let i = 0; i < 3; i++) siblings.push(await create(app));
    typed(app, target, 'Hallo, hörst du mich?');
    typed(app, target, 'Die Druckerei benötigt die Umschlagfarbe Kornblumenblau.');
    for (let i = 0; i < 108; i++) typed(app, target, `Schritt ${i}`);
    for (const id of siblings) typed(app, id, 'Hallo, hörst du mich?');
    for (const id of [target, ...siblings]) await rename(app, id, 'Druckerei');

    await select(app, recent);
    const active = await client(app.url, []);
    try {
      const state = app.store.snapshot(recent).session;
      const result = await search(app, '  kornblumenblau  ');
      expect(result.hits).toHaveLength(1);
      const hit = result.hits[0]!;
      expect(hit).toMatchObject({
        kind: 'typed',
        conversation: { id: conversationId(target), title: 'Druckerei' },
        snippet: {
          before: 'Die Druckerei benötigt die Umschlagfarbe ',
          match: 'Kornblumenblau',
          after: '.',
        },
      });
      const first = await body<ConversationView>(
        await read(app, `${base}/${hit.conversation.id}?limit=100`),
      );
      expect(first.nextCursor).toBeDefined();
      expect(first.entries.find((entry) => entry.sequence === hit.sequence)?.time).toBe(hit.time);
      expect(app.store.conversations.selected(options.cwd)).toBe(recent);
      expect(app.store.snapshot(recent).session).toEqual(state);
      expect(active.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      active.ws.close();
      await active.closed;
    }

    const titles = await search(app, 'DRUCKEREI', '&limit=1');
    expect(titles.hits).toHaveLength(1);
    expect(titles.hits[0]?.kind).toBe('title');
    expect(titles.nextCursor).toBeDefined();
    const next = await search(app, 'DRUCKEREI', `&limit=1&cursor=${titles.nextCursor}`);
    expect(next.hits).toHaveLength(1);
    expect(next.hits[0]?.conversation.id).not.toBe(titles.hits[0]?.conversation.id);
    expect((await search(app, ' \t ')).hits).toEqual([]);
    const title = (await search(app, 'DRUCKEREI')).hits.find(
      (hit) => hit.conversation.id === conversationId(target),
    );
    expect(title?.preview).toContain('Kornblumenblau');
  } finally {
    app.close();
  }
});

test('speech search follows the visible text across pages and interleaved writes', async () => {
  const options = workspace();
  const app = startTestRuntime(options);
  const target = app.store.conversations.selected(options.cwd)!;
  const other = await create(app);
  try {
    for (let i = 0; i < 99; i++) typed(app, target, `Schritt ${i}`);
    const say = (text: string, metadata?: Partial<TranscriptInput>) =>
      app.store.transcript(target, { ...spoken, ...metadata, text });

    say('Kornblumen');
    typed(app, other, 'Zwischenzeitlicher Beitrag');
    say('blau');
    say('\u0308nchen.', { inputId: 'trip', providerTiming: { startMs: 1500, endMs: 1600 } });
    typed(app, other, 'Anderes Gespräch');
    say('Reise nach Mu', { inputId: 'trip', providerTiming: { startMs: 1100, endMs: 1499 } });
    say('Fahr', { inputId: 'first' });
    say('karte', { inputId: 'second' });
    say('Vor', { inputId: 'speaker' });
    say('hang', { role: 'assistant', inputId: 'speaker', responseId: 'speaker' });
    say('Ab', { role: 'assistant', providerGen: 2, hearing: 'interrupted' });
    say('bruch', { role: 'assistant', providerGen: 2, hearing: 'uncertain' });
    say('Wartet', { providerGen: 3, providerTiming: { startMs: 100, endMs: 1500 } });
    say(' auf Papier.', { providerGen: 3, providerTiming: { startMs: 3400, endMs: 4100 } });
    say(' schon lange', { providerGen: 3, providerTiming: { startMs: 1650, endMs: 3300 } });
    say('Kornblumenblau', { toolDelivery: true });
    say('Not a message', {
      role: 'assistant',
      toolEvent: { kind: 'tool_call', tool: 'fixture', state: 'running' },
    });

    const page = await body<ConversationView>(
      await read(app, `${base}/${conversationId(target)}?limit=100`),
    );
    const rows = threadItems(app.store.conversations.history(target), {}, conversationId(target));
    const hits = (await search(app, 'Kornblumenblau')).hits;
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: 'voice',
      sequence: page.nextCursor,
      snippet: { match: 'Kornblumenblau' },
    });
    for (const query of ['münchen.', 'schon   lange auf', 'Kornblumenblau']) {
      const result = await search(app, query);
      expect(result.hits).toHaveLength(1);
      const hit = result.hits[0]!;
      const visible = rows.find((row) => row.id === String(hit.sequence))!;
      expect(visible.text.normalize('NFC')).toContain(hit.snippet.match);
    }
    for (const query of ['Fahrkarte', 'Vorhang', 'Abbruch', 'münchen!', '.*', 'Not a message'])
      expect((await search(app, query)).hits).toEqual([]);
  } finally {
    app.close();
  }
});

test('folder-scoped search survives restart and a deleted hit cannot open another conversation', async () => {
  const options = workspace();
  const secondFolder = join(options.root, 'second');
  mkdirSync(secondFolder);
  let app = startTestRuntime(options);
  const first = app.store.conversations.selected(options.cwd)!;
  try {
    const original = await create(app);
    typed(app, original, 'Only in the first working folder.');
    await rename(app, original, 'First');
    await select(app, first);
    const before = (await search(app, 'only in')).hits[0]!;
    app.close();
    app = startTestRuntime({ ...options, cwd: secondFolder });
    expect((await search(app, 'first')).hits).toEqual([]);
    expect((await read(app, `${base}/${before.conversation.id}`)).status).toBe(404);
    app.close();
    app = startTestRuntime(options);
    expect((await search(app, 'only in')).hits).toEqual([before]);

    const token = createToken(options, 'search-fixture');
    expect(
      (await read(app, `${base}/search?q=first`, { headers: { Authorization: `Bearer ${token}` } }))
        .status,
    ).toBe(403);
    for (const suffix of [
      '',
      '?q=first&cursor=made-up',
      '?q=first&cursor=9999999999999999:0',
      `?q=${'x'.repeat(201)}`,
    ])
      expect((await read(app, `${base}/search${suffix}`)).status).toBe(400);
    expect(
      (
        await read(app, `${base}/${before.conversation.id}`, {
          method: 'DELETE',
          headers: { 'Idempotency-Key': 'delete-search-hit' },
        })
      ).status,
    ).toBe(200);
    expect((await read(app, `${base}/${before.conversation.id}`)).status).toBe(404);
    expect((await search(app, 'only in')).hits).toEqual([]);
    expect(app.store.conversations.selected(options.cwd)).toBe(first);
  } finally {
    app.close();
  }
});

test('the server forwards call audio while a large conversation search is waiting to continue', async () => {
  const options = workspace();
  const paused = Promise.withResolvers<void>();
  const received = Promise.withResolvers<AudioPacket>();
  let resume = () => {};
  let arm = false;
  const live = new (class extends RelayLive {
    override sendAudio(packet: AudioPacket) {
      const accepted = super.sendAudio(packet);
      if (accepted) received.resolve(packet);
      return accepted;
    }
  })();
  const app = startTestRuntime(options, {
    live: () => live,
    liveScheduler: {
      after(milliseconds, work) {
        if (arm && milliseconds === 0) {
          arm = false;
          resume = work;
          paused.resolve();
          return () => {};
        }
        const timer = setTimeout(work, milliseconds);
        return () => clearTimeout(timer);
      },
    },
  });
  const selected = app.store.conversations.selected(options.cwd)!;
  try {
    const target = await create(app);
    app.store.transaction(() => {
      for (let i = 0; i < 2200; i++) typed(app, target, `Step ${i}.`);
    });
    const words = '🟢'.repeat(90) + ' Wortzeichen!? ' + '🔵'.repeat(100);
    typed(app, target, words);
    typed(app, target, 'Wortzeichen!? again.');
    await select(app, selected);
    const active = await client(app.url, []);
    try {
      const { clientGen, providerGen, playbackEpoch } = app.store.snapshot(selected).session;
      arm = true;
      const result = search(app, 'wortzeichen!?', '&limit=1');
      await paused.promise;
      active.ws.send(
        encodeAudio({
          header: {
            version: 1,
            clientGen,
            providerGen,
            playbackEpoch,
            segment: 0,
            position: 0,
            sampleRate: 24000,
            samples: 2,
          },
          samples: new Int16Array([200, -200]),
        }),
      );
      expect((await received.promise).samples).toEqual(new Int16Array([200, -200]));
      resume();
      const page = await result;
      expect(page.hits).toHaveLength(1);
      expect(page.hits[0]?.snippet).toEqual({
        before: `…${'🟢'.repeat(59)} `,
        match: 'Wortzeichen!?',
        after: ` ${'🔵'.repeat(81)}…`,
      });
      const more = await search(app, 'wortzeichen!?', `&limit=1&cursor=${page.nextCursor}`);
      expect(more.hits).toHaveLength(1);
      expect(more.hits[0]?.sequence).toBe(page.hits[0]!.sequence! + 1);
      expect(more.nextCursor).toBeUndefined();
    } finally {
      resume();
      active.ws.close();
      await active.closed;
    }
  } finally {
    app.close();
  }
});
