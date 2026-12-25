import { conversationId } from '@ovh/core';
import { RelayLive } from '../fixtures/relay-live';
import { expect } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { messagesFixture } from '../unit/messages-fixture';
import type { Replay } from './format';

/** Historical readiness and retry timing, with neutral reconstructed task content. */
export function startQuiet(r: Replay): void {
  expect(r.events.filter((e) => e.type === 'live.ready')).toHaveLength(2);
  expect(
    new Set(
      r.events
        .filter((e) => e.type === 'record.changed' && e.data['state'] === 'pending')
        .map((e) => e.data['attemptIndex']),
    ),
  ).toHaveProperty('size', 2);
  for (const priorAttempt of [false, true]) {
    const f = messagesFixture();
    const taskId = parseId('task', f.ids.next('task'));
    f.store.putRecord({
      id: taskId,
      sessionId: f.sessionId,
      conversationId: conversationId(f.sessionId),
      state: 'cancelled',
      data: {
        title: 'Synthetic task',
        agent: 'worker',
        finishedAt: f.time.clock.now(),
        noticePending: true,
        output: 'Full synthetic result remains available',
      },
    });
    const live = new RelayLive();
    const spoken: unknown[] = [];
    live.inject = (text, mode) => {
      if (mode === 'spoken') spoken.push(text);
    };
    const playback = new AttentionPlayback({
      attention: f.attention,
      live,
    });
    try {
      if (priorAttempt) {
        const previous = f.delivery.take('pause')!;
        f.delivery.settle(previous.attemptId, { outcome: 'interrupted' });
      }
      let previousTime = 0;
      let starts = 0;
      for (const e of r.events) {
        f.time.advance(e.at - previousTime);
        previousTime = e.at;
        if (e.type === 'live.ready') {
          playback.disconnected();
          f.store.claimVoice(
            f.sessionId,
            f.store.snapshot(f.sessionId).session.clientGen,
            { token: String(starts), callId: `call-${starts}`, newStart: true },
            { hash: (text) => text },
          );
          starts++;
          playback.inject('pause');
        }
        if (e.type === 'record.changed' && e.data['state'] === 'pending') playback.inject('pause');
        if (starts) expect(spoken).toHaveLength(1);
      }
      f.time.advance(60000);
      expect(playback.inject('pause')).toBe(false);
      expect(f.messages.list()[0]!.attempts).toHaveLength(priorAttempt ? 2 : 1);
      playback.ended();
      expect(f.store.record(taskId)?.data).toMatchObject({
        output: 'Full synthetic result remains available',
      });
      expect(
        f.store.conversations.history(f.sessionId).find((entry) => entry.kind === 'task_notice'),
      ).toMatchObject({
        kind: 'task_notice',
        taskId,
      });
      const freshId = parseId('task', f.ids.next('task'));
      f.store.putRecord({
        id: freshId,
        sessionId: f.sessionId,
        conversationId: conversationId(f.sessionId),
        state: 'completed',
        data: {
          agent: 'worker',
          title: 'New task',
          finishedAt: f.time.clock.now(),
          noticePending: true,
        },
      });
      expect(playback.inject('pause')).toBe(true);
      expect(spoken).toHaveLength(2);
    } finally {
      f.close();
    }
  }
}
