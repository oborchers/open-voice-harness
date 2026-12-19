import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { database, harness } from '../unit/helpers';
import { virtualTime } from '../unit/time';

const digest = { hash: (text: string) => createHash('sha256').update(text).digest('hex') };
test('SQLite reopen retains hashed ownership, transcript roles, budget and stale generation fences', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-voice-state-'));
  const path = join(root, 'runtime.sqlite');
  const time = virtualTime();
  try {
    const first = harness(database(path), time.clock);
    const id = first.store.resume('/test').id;
    first.store.claimVoice(id, 0, { token: 'first-token', newStart: true }, digest);
    expect(first.store.voice.callGeneration(id)).toBe(1);
    expect(first.store.voice.connectionDelay(id, 5000)).toBe(0);
    expect(first.store.voice.reserveProvider(id, 1)).toBe(true);
    expect(first.store.voice.connectionDelay(id, 5000)).toBe(5000);
    expect(first.store.voice.reserveIdleProvider(id, 1)).toBe(true);
    first.store.transcript(id, {
      role: 'user',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'Question',
    });
    first.store.voice.budget(id, true);
    time.advance(5000);
    first.store.transcript(id, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'Uncertain generated output',
    });
    first.store.voice.away(id);
    expect(first.store.voice.messageGeneration(id)).toBe(2);
    const row = first.db.query('SELECT value FROM voice_state WHERE session_id=?').get(id) as {
      value: string;
    };
    expect(row.value).not.toContain('first-token');
    first.store.close();
    time.advance(1000);
    const second = harness(database(path), time.clock);
    second.store.voice.recover(id);
    expect(second.store.voice.callGeneration(id)).toBe(1);
    expect(second.store.voice.budget(id, false)).toBe(5000);
    expect(second.store.voice.reserveIdleProvider(id, 1)).toBe(false);
    expect(second.store.conversations.history(id)).toMatchObject([
      { role: 'user', text: 'Question' },
      { role: 'assistant' },
    ]);
    const resumed = second.store.claimVoice(
      id,
      1,
      { token: 'next-token', resumeToken: 'first-token' },
      digest,
    );
    expect(second.store.voice.reserveProvider(id, 1)).toBe(true);
    expect(second.store.voice.reserveProvider(id, 1)).toBe(false);
    expect(second.store.voice.callGeneration(id)).toBe(1);
    expect(resumed).toMatchObject({ resumed: true, gap: 1000, session: { clientGen: 2 } });
    expect(second.store.voice.messageGeneration(id)).toBe(1);
    expect(second.store.accepts(id, { clientGen: 1 })).toBe(false);
    expect(() => second.store.claimVoice(id, 1, { token: 'loser' }, digest)).toThrow('taken_over');
    const invalid = second.store.claimVoice(
      id,
      2,
      { token: 'third-token', resumeToken: 'first-token' },
      digest,
    );
    expect(invalid.resumed).toBe(false);
    second.store.voice.recover(id);
    expect(second.store.voice.budget(id, false)).toBe(5000);
    second.store.claimVoice(id, 3, { token: 'restart', newStart: true }, digest);
    expect(second.store.voice.callGeneration(id)).toBe(2);
    second.store.claimVoice(
      id,
      4,
      { token: 'resume', newStart: true, resumeToken: 'restart' },
      digest,
    );
    expect(second.store.voice.callGeneration(id)).toBe(2);
    expect(second.store.voice.connectionDelay(id, 5000)).toBe(0);
    expect(second.store.voice.budget(id, false)).toBe(0);
    expect(second.store.voice.reserveIdleProvider(id, 1)).toBe(false);
    time.advance(3600000);
    expect(second.store.voice.reserveIdleProvider(id, 1)).toBe(true);
    second.store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a saved call from an older client counts as a call even without a new-start flag', () => {
  const { db, store } = harness();
  try {
    const id = store.resume('/test').id;
    store.claimVoice(id, 0, { token: 'legacy' }, digest);
    db.query(
      "UPDATE voice_state SET value=json_remove(value,'$.deliveryGen') WHERE session_id=?",
    ).run(id);
    expect(store.voice.callGeneration(id)).toBe(0);
    expect(store.voice.deliveryGeneration(id)).toBe(1);
    expect(store.voice.messageGeneration(id)).toBe(1);
    expect(store.voice.lastCallEnd(id)).toBeUndefined();
    store.claimVoice(id, 1, { token: 'resume', resumeToken: 'legacy' }, digest);
    expect(store.voice.deliveryGeneration(id)).toBe(1);
    store.claimVoice(id, 2, { token: 'next' }, digest);
    expect(store.voice.deliveryGeneration(id)).toBe(2);
    expect(store.voice.callGeneration(id)).toBe(0);
    expect(store.voice.messageGeneration(id)).toBe(2);
    store.voice.endCall(id);
    expect(store.voice.deliveryGeneration(id)).toBe(2);
    expect(store.voice.messageGeneration(id)).toBe(3);
  } finally {
    store.close();
  }
});
