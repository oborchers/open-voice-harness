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
    first.store.claimVoice(
      id,
      0,
      { token: 'first-token', callId: 'call-one', newStart: true },
      digest,
    );
    expect(first.store.voice.callId(id)).toBe('call-one');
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
    expect(first.store.voice.callState(id)).toMatchObject({ betweenCalls: true });
    const row = first.db.query('SELECT value FROM voice_state WHERE session_id=?').get(id) as {
      value: string;
    };
    expect(row.value).not.toContain('first-token');
    first.store.close();
    time.advance(1000);
    const second = harness(database(path), time.clock);
    second.store.voice.recover(id);
    expect(second.store.voice.callId(id)).toBe('call-one');
    expect(second.store.voice.budget(id, false)).toBe(5000);
    expect(second.store.voice.reserveIdleProvider(id, 1)).toBe(false);
    expect(second.store.conversations.history(id)).toMatchObject([
      { role: 'user', text: 'Question' },
      { role: 'assistant' },
    ]);
    const resumed = second.store.claimVoice(
      id,
      1,
      { token: 'next-token', callId: 'call-two', resumeToken: 'first-token' },
      digest,
    );
    expect(second.store.voice.reserveProvider(id, 1)).toBe(true);
    expect(second.store.voice.reserveProvider(id, 1)).toBe(false);
    expect(second.store.voice.callId(id)).toBe('call-one');
    expect(resumed).toMatchObject({ resumed: true, gap: 1000, session: { clientGen: 2 } });
    expect(second.store.voice.callState(id)).toMatchObject({ betweenCalls: false });
    expect(second.store.accepts(id, { clientGen: 1 })).toBe(false);
    expect(() =>
      second.store.claimVoice(id, 1, { token: 'loser', callId: 'call-loser' }, digest),
    ).toThrow('taken_over');
    second.store.voice.confirmResume(id);
    const invalid = second.store.claimVoice(
      id,
      2,
      { token: 'third-token', callId: 'call-third-token', resumeToken: 'first-token' },
      digest,
    );
    expect(invalid.resumed).toBe(false);
    second.store.voice.recover(id);
    expect(second.store.voice.budget(id, false)).toBe(5000);
    second.store.claimVoice(
      id,
      3,
      { token: 'restart', callId: 'call-restart', newStart: true },
      digest,
    );
    expect(second.store.voice.callId(id)).toBe('call-restart');
    second.store.claimVoice(
      id,
      4,
      { token: 'resume', callId: 'call-resume', newStart: true, resumeToken: 'restart' },
      digest,
    );
    expect(second.store.voice.callId(id)).toBe('call-restart');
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

test('a claim without a valid resume token starts a call and remembers the one before it', () => {
  const { store } = harness();
  try {
    const id = store.resume('/test').id;
    expect(store.voice.callState(id)).toEqual({
      callId: '',
      previousCallId: '',
      betweenCalls: false,
    });
    store.claimVoice(id, 0, { token: 'first', callId: 'call-first' }, digest);
    expect(store.voice.callState(id)).toMatchObject({ callId: 'call-first', previousCallId: '' });
    store.claimVoice(
      id,
      1,
      { token: 'resume', callId: 'call-ignored', resumeToken: 'first' },
      digest,
    );
    expect(store.voice.callState(id)).toMatchObject({ callId: 'call-first', previousCallId: '' });
    store.claimVoice(id, 2, { token: 'next', callId: 'call-next' }, digest);
    expect(store.voice.callState(id)).toMatchObject({
      callId: 'call-next',
      previousCallId: 'call-first',
      betweenCalls: false,
    });
    store.voice.endCall(id);
    expect(store.voice.callState(id)).toMatchObject({ callId: 'call-next', betweenCalls: true });
  } finally {
    store.close();
  }
});
