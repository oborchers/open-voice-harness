import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { Event, ModelStep, TypedMessage } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';

test('typed acceptance commits transcript before the audio-sourced message event', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-event-order-'));
  const answer = Promise.withResolvers<ModelStep>();
  const runtime = startTestRuntime(
    { cwd: root, home: root, port: 0 },
    {
      textModel: { turn: () => answer.promise },
    },
  );
  try {
    const session = runtime.store.events(0)[0]!.sessionId;
    const cursor = runtime.store.watermark();
    let accepted: Event[] = [];
    const off = runtime.store.subscribe((event) => {
      if (
        event.type === 'conversation.message' &&
        (event.data as Pick<TypedMessage, 'state'>).state === 'queued'
      )
        accepted = runtime.store.events(cursor);
    });
    const response = await fetch(
      new URL(`/v1/conversations/${conversationId(session)}/messages`, runtime.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-order' },
        body: JSON.stringify({ text: 'Run checks' }),
      },
    );
    expect(response.status).toBe(200);
    const message = (await response.json()) as TypedMessage;
    off();
    const events = accepted;
    expect(events.map(({ type, refs, source }) => ({ type, refs, source }))).toEqual([
      { type: 'conversation.transcript', refs: [session], source: 'runtime' },
      // The first message names the conversation in the list.
      { type: 'conversations.changed', refs: [], source: 'runtime' },
      { type: 'conversation.message', refs: [session], source: 'audio' },
    ]);
    expect(events[0]!.data).toMatchObject({
      typedMessageId: message.id,
      role: 'user',
      text: 'Run checks',
    });
    expect(events[2]!.data).toMatchObject({ id: message.id, state: 'queued' });
  } finally {
    answer.resolve({ text: 'Passed', toolCalls: [], finish: 'stop' });
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});
