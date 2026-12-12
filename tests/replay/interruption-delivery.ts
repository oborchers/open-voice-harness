import { expect } from 'bun:test';
import { MessageDelivery, Messages, PendingInputs, StateAttention } from '@ovh/core';
import type { ProfileText } from '@ovh/core/contracts';
import { FakeLive, gptLiveCapabilities } from '@ovh/live';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { fixture } from '../unit/relay-fixture';
import { harness } from '../unit/helpers';
import { virtualTime } from '../unit/time';
import type { Replay } from './format';

/** Old assistant output is evidence, never a fake model response or an instruction. */
export function parrotInterruption(r: Replay): void {
  const f = fixture({}, undefined, gptLiveCapabilities);
  const steering: ProfileText[] = [];
  Object.defineProperty(f.live, 'steer', {
    value: (text: ProfileText) => {
      steering.push(text);
      return true;
    },
  });
  const c = f.client();
  f.hello(c);
  // The range starts with a stop of the answer that was already playing.
  f.output();
  let previous = 0,
    pending = false,
    confirmed = 0;
  try {
    for (const e of r.events) {
      f.time.advance(e.at - previous);
      previous = e.at;
      if (e.type === 'playback.clear') {
        f.relay.receive(
          c.link,
          JSON.stringify({
            type: 'clear',
            clientGen: f.state().clientGen,
            providerGen: f.state().providerGen,
            playbackEpoch: f.state().playbackEpoch + 1,
            rendered: 0,
            discarded: 0,
            reason: e.data['reason'],
          }),
        );
        pending = true;
        expect(steering).toHaveLength(confirmed);
      }
      if (e.type === 'live.transcript') {
        f.emit({
          type: 'transcript',
          providerGen: f.state().providerGen,
          role: e.data['role'] as 'user' | 'assistant',
          text: String(e.data['text']),
        });
        if (pending && e.data['role'] === 'user') {
          pending = false;
          confirmed++;
        }
        expect(steering).toHaveLength(confirmed);
      }
    }
    expect(confirmed).toBeGreaterThan(0);
    expect(steering[0]).toContain('Do not repeat');
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
}

export function repeatedResult(r: Replay): void {
  expect(
    new Set(r.events.filter((e) => e.type === 'record.changed').map((e) => e.data['messageIndex'])),
  ).toEqual(new Set([0]));
  const time = virtualTime();
  const h = harness(undefined, time.clock);
  const sessionId = h.store.resume('/test').id;
  const attention = new StateAttention(() => ({ count: 1, summary: '' }));
  const ports = { ...h, ...time, sessionId, attention };
  const inputs = new PendingInputs(ports);
  const messages = new Messages({ ...ports, inputs });
  const delivery = new MessageDelivery(messages);
  attention.bindDelivery(delivery);
  const injected: unknown[] = [];
  const live = new FakeLive();
  live.inject = (text) => {
    injected.push(text);
  };
  const playback = new AttentionPlayback({
    attention,
    store: h.store,
    id: sessionId,
    live,
  });
  const message = messages.notify({
    text: 'Synthetic task result',
    sender: 'agent',
    priority: 'pause',
  });
  const seen = new Set<number>();
  let previous = 0,
    stopped = false;
  try {
    for (const e of r.events) {
      time.advance(e.at - previous);
      previous = e.at;
      if (e.type === 'record.changed' && e.data['state'] === 'pending') {
        const index = Number(e.data['attemptIndex']);
        if (!seen.has(index)) {
          seen.add(index);
          const before = injected.length;
          const started = playback.inject('pause');
          if (stopped) {
            expect(started).toBe(false);
            expect(injected).toHaveLength(before);
          } else expect(started).toBe(true);
        }
      }
      if (e.type === 'playback.clear') {
        h.store.connect(sessionId, 'playback');
        playback.interrupt(e.data['reason'] as 'speech' | 'manual');
        stopped = true;
      }
      if (e.type === 'live.transcript' && e.data['role'] === 'user' && stopped)
        playback.confirmInterruption?.();
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(messages.get(message.message.id).message.state).toBe('uncertain');
    expect(messages.get(message.message.id).attempts).toHaveLength(1);
    expect(h.store.conversations.history(sessionId).at(-1)?.text).toBe('Synthetic task result');
    const restarted = new MessageDelivery(messages);
    expect(restarted.take('pause')).toBeUndefined();
    restarted.close();
  } finally {
    delivery.close();
    messages.close();
    inputs.close();
    h.store.close();
  }
  expect(time.pending).toBe(0);
}
