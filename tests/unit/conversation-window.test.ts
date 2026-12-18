import { expect, test } from 'bun:test';
import { conversationId, effectiveConfig, Tokens } from '@ovh/core';
import type { ConversationView } from '@ovh/core/contracts';
import { api } from '../../packages/server/src/ingress/api';
import { resolvedLive } from '../live/configured-adapter';
import { harness } from './helpers';

function fixture(count: number) {
  const h = harness();
  const first = h.store.resume('/project');
  const user = { role: 'user', origin: 'typed', hearing: 'received' } as const;
  const sequences = Array.from(
    { length: count },
    (_, index) => h.store.transcript(first.id, { ...user, text: `Entry ${index + 1}.` })!.sequence,
  );
  const id = conversationId(first.id);
  const config = effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
  const route = api({
    resolveLive: () => resolvedLive(config.values.profile),
    store: h.store,
    tokens: new Tokens(h.db, { hash: (s) => s }, h.ids),
    config,
    sessionId: first.id,
    origins: new Set(['http://localhost']),
    openapi: {},
  });
  const read = async (query: string) => {
    const response = await route(
      new Request(`http://localhost/v1/conversations/${id}?${query}`, {
        headers: { Host: 'localhost' },
      }),
    );
    return { status: response.status, view: (await response.json()) as ConversationView };
  };
  return { ...h, id, sequences, read };
}
const texts = (view: ConversationView) => view.entries.map((entry) => entry.text);

test('the newest window is read oldest first and points at the older entries', async () => {
  const f = fixture(120);
  try {
    const { status, view } = await f.read('latest=true&limit=50');
    expect(status).toBe(200);
    expect(view.entries).toHaveLength(50);
    expect(texts(view)[0]).toBe('Entry 71.');
    expect(texts(view).at(-1)).toBe('Entry 120.');
    expect(view.nextCursor).toBeUndefined();
    expect(view.previousCursor).toBe(f.sequences[70]);
    const older = (await f.read(`before=${view.previousCursor}&limit=50`)).view;
    expect(texts(older)[0]).toBe('Entry 21.');
    expect(texts(older).at(-1)).toBe('Entry 70.');
    const oldest = (await f.read(`before=${older.previousCursor}&limit=50`)).view;
    expect(oldest.entries).toHaveLength(20);
    expect(texts(oldest)[0]).toBe('Entry 1.');
    expect(oldest.previousCursor).toBeUndefined();
  } finally {
    f.store.close();
  }
});

test('a window around a sequence holds it with entries on both sides', async () => {
  const f = fixture(100);
  try {
    const { view } = await f.read(`around=${f.sequences[49]}&limit=20`);
    expect(view.entries).toHaveLength(20);
    expect(texts(view)).toContain('Entry 50.');
    expect(texts(view)[0]).toBe('Entry 41.');
    expect(texts(view).at(-1)).toBe('Entry 60.');
    expect(view.previousCursor).toBe(f.sequences[40]);
    expect(view.nextCursor).toBe(f.sequences[59]);
    const newer = (await f.read(`cursor=${view.nextCursor}&limit=20`)).view;
    expect(texts(newer)[0]).toBe('Entry 61.');
    // Near an end the other side fills the window.
    const start = (await f.read(`around=${f.sequences[1]}&limit=20`)).view;
    expect(texts(start)[0]).toBe('Entry 1.');
    expect(start.entries).toHaveLength(20);
    expect(start.previousCursor).toBeUndefined();
    const end = (await f.read(`around=${f.sequences[99]}&limit=20`)).view;
    expect(texts(end).at(-1)).toBe('Entry 100.');
    expect(end.entries).toHaveLength(20);
    expect(end.nextCursor).toBeUndefined();
  } finally {
    f.store.close();
  }
});

test('a short transcript is one complete window and a forward page keeps its shape', async () => {
  const f = fixture(3);
  try {
    const { view } = await f.read('latest=true');
    expect(view.entries).toHaveLength(3);
    expect(view.previousCursor).toBeUndefined();
    expect(view.nextCursor).toBeUndefined();
    const forward = (await f.read('limit=2')).view;
    expect(texts(forward)).toEqual(['Entry 1.', 'Entry 2.']);
    expect(forward.nextCursor).toBe(f.sequences[1]);
    expect(forward.previousCursor).toBeUndefined();
  } finally {
    f.store.close();
  }
});

test('a read names one position only', async () => {
  const f = fixture(3);
  try {
    for (const query of [
      'latest=true&before=2',
      'cursor=1&around=2',
      'before=1&around=2',
      'before=0',
      'before=a',
      'around=-1',
      'latest=yes',
      'latest=false&cursor=1',
      'latest=false&before=2',
      'latest=false&around=2',
    ])
      expect((await f.read(query)).status).toBe(400);
    expect((await f.read('latest=false')).status).toBe(200);
  } finally {
    f.store.close();
  }
});

test('a window does not start in the middle of one spoken turn', async () => {
  const f = fixture(0);
  try {
    const first = f.store.resume('/project');
    const spoken = { role: 'assistant', origin: 'voice', hearing: 'played' } as const;
    for (const text of ['Before.', 'One ', 'turn ', 'in ', 'parts.', 'After.'])
      f.store.transcript(first.id, {
        ...spoken,
        text,
        ...(text === 'Before.' || text === 'After.'
          ? { responseId: text }
          : { responseId: 'turn' }),
      });
    const all = (await f.read('latest=true')).view.entries;
    const turn = all.filter((entry) => entry.responseId === 'turn');
    expect(turn).toHaveLength(4);
    // A window of two would start at "in "; the rest of the turn comes with it.
    const { view } = await f.read('latest=true&limit=3');
    expect(view.entries.map((entry) => entry.text)).toEqual([
      'One ',
      'turn ',
      'in ',
      'parts.',
      'After.',
    ]);
    expect(view.previousCursor).toBe(turn[0]!.sequence);
  } finally {
    f.store.close();
  }
});

test('an identified spoken turn is whole even with another entry between its fragments', async () => {
  const f = fixture(0);
  try {
    const first = f.store.resume('/project');
    const say = (role: 'user' | 'assistant', text: string, responseId?: string) =>
      f.store.transcript(first.id, {
        role,
        origin: 'voice',
        hearing: 'received',
        text,
        ...(responseId ? { responseId } : {}),
      });
    say('assistant', 'Start ', 'turn');
    say('user', 'Hm.');
    say('assistant', 'middle ', 'turn');
    say('assistant', 'end.', 'turn');
    const { view } = await f.read('latest=true&limit=1');
    expect(view.entries.map((entry) => entry.text)).toEqual(['Start ', 'Hm.', 'middle ', 'end.']);
    expect(view.previousCursor).toBeUndefined();
  } finally {
    f.store.close();
  }
});
