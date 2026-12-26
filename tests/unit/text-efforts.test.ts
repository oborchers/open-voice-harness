import { expect, test } from 'bun:test';
import { harness } from './helpers';

test('a later reasoning effort replaces the earlier one and keeps the text model', () => {
  const f = harness();
  try {
    const id = f.store.create('/folder').id;
    f.store.textModels.set(id, 'gpt-6.1-terra');
    expect(f.store.textEfforts.get(id)).toBeUndefined();
    f.store.textEfforts.set(id, 'low');
    f.store.textEfforts.set(id, 'high');
    expect(f.store.textEfforts.get(id)).toBe('high');
    f.store.textEfforts.set(id, null);
    expect(f.store.textEfforts.get(id)).toBeUndefined();
    expect(f.store.textModels.get(id)).toBe('gpt-6.1-terra');
  } finally {
    f.store.close();
  }
});

test('a conversation with only a reasoning effort is not unused, and deleting it removes the choice', () => {
  const f = harness();
  try {
    const id = f.store.create('/folder').id;
    f.store.textEfforts.set(id, 'low');
    expect(f.store.conversations.unused(id)).toBe(false);
    f.store.textEfforts.set(id, null);
    expect(f.store.conversations.unused(id)).toBe(true);
    f.store.textEfforts.set(id, 'low');
    f.store.conversations.remove(id);
    expect(f.db.query('SELECT * FROM conversation_text_efforts').all()).toEqual([]);
  } finally {
    f.store.close();
  }
});
