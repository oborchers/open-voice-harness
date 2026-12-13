import { expect } from 'bun:test';
import { Messages, MessageDelivery, PendingInputs, StateAttention } from '@ovh/core';
import { harness } from './helpers';
import { virtualTime } from './time';

export function messagesFixture() {
  const time = virtualTime();
  const h = harness(undefined, time.clock);
  const sessionId = h.store.resume('/test').id;
  const attention = new StateAttention(() => ({
    count: h.store.snapshot(sessionId).messages.length,
    summary: '',
  }));
  const inputs = new PendingInputs({ ...h, sessionId, ...time, attention });
  const ports = {
    ...h,
    ...time,
    sessionId,
    attention,
    inputs,
    readVoiceStatus(id: typeof sessionId) {
      const since = h.store.voice.since(id);
      return since === undefined
        ? undefined
        : { active: true, state: 'ready' as const, active_since: since };
    },
  };
  const messages = new Messages(ports);
  const delivery = new MessageDelivery(messages);
  attention.bindDelivery(delivery);
  return {
    ...ports,
    messages,
    delivery,
    time,
    close() {
      delivery.close();
      messages.close();
      inputs.close();
      h.store.close();
      expect(time.pending).toBe(0);
    },
  };
}
