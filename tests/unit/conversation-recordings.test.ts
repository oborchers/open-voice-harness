import { expect, test } from 'bun:test';
import type { LiveRecordingCheckpoint } from '@ovh/core';
import { harness } from './helpers';

test('a replaced recording ignores its old finalizer and keeps the successor checkpoint', async () => {
  const { store } = harness();
  try {
    const { id } = store.resume('/test');
    const finishOld = store.conversations.beginRecording(id);
    const old = store.conversations.recording(id);
    const finishCurrent = store.conversations.beginRecording(id);
    const current = store.conversations.recording(id);
    expect(await old).toBeUndefined();

    const checkpoint: LiveRecordingCheckpoint = {
      id: 'current-recording',
      signature: 'current-signature',
      overrides: [],
      contextTokens: 42,
      through: 1,
      missing: [],
      finalizedAt: 123,
    };
    let staleFinalized = false;
    finishOld(() => {
      staleFinalized = true;
      return { ...checkpoint, id: 'stale-recording' };
    });
    expect(staleFinalized).toBe(false);
    expect(store.conversations.recording(id)).toBe(current);
    finishCurrent(() => checkpoint);
    expect(await current).toEqual(checkpoint);
    expect(store.conversations.recording(id)).toEqual(checkpoint);
  } finally {
    store.close();
  }
});
