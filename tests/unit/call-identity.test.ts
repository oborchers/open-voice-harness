import { expect, test } from 'bun:test';
import { Messages, MessageDelivery } from '@ovh/core';
import { messagesFixture } from './messages-fixture';

const digest = { hash: (text: string) => text };
const notice = { text: 'All tests passed', sender: 'worker', priority: 'pause' } as const;
type Fixture = ReturnType<typeof messagesFixture>;

function claim(f: Fixture, name: string, resumeToken?: string, sessionId = f.sessionId) {
  return f.store.claimVoice(
    sessionId,
    f.store.session(sessionId).clientGen,
    {
      token: name,
      callId: `call-${name}`,
      ...(resumeToken ? { resumeToken } : { newStart: true }),
    },
    digest,
  );
}
const read = (f: Fixture, id: string) => f.store.conversations.inbox.preferences.state(id, 0);

test('a late acceptance from an earlier call changes nothing in the current call', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    const { message } = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    f.store.voice.endCall(f.sessionId);
    claim(f, 'b');
    expect(f.store.voice.callState(f.sessionId)).toMatchObject({ callId: 'call-b' });
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    expect(read(f, message.id)).not.toBe('read');
    f.delivery.settle(item.attemptId, { outcome: 'ended' });
    // The same acceptance inside its own call marks the message as read.
    const again = f.messages.notify({ ...notice, text: 'Second' });
    const second = f.delivery.take('pause');
    f.delivery.settle(second!.attemptId, { outcome: 'accepted' });
    expect(read(f, again.message.id)).toBe('read');
  } finally {
    f.close();
  }
});

test('a late acceptance from an earlier provider connection ends that attempt only', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    const { message } = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    f.store.connect(f.sessionId, 'provider');
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    expect(f.messages.get(message.id)).toMatchObject({
      message: { state: 'queued' },
      attempts: [{ state: 'interrupted' }],
    });
    expect(read(f, message.id)).not.toBe('read');
    expect(f.delivery.take('pause')).toBeDefined();
  } finally {
    f.close();
  }
});

test('reconnecting in the middle of an announcement keeps the call and speaks it once', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    const { message } = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.store.voice.away(f.sessionId);
    const resumed = claim(f, 'a2', 'a');
    expect(resumed.resumed).toBe(true);
    expect(f.store.voice.callId(f.sessionId)).toBe('call-a');
    f.delivery.settle(item.attemptId, { outcome: 'ended' });
    expect(f.messages.get(message.id)).toMatchObject({
      message: { state: 'accepted' },
      attempts: [{ state: 'accepted', data: { callId: 'call-a' } }],
    });
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});

test('an announcement that the user interrupted is repeated once after the reconnect', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    f.messages.notify(notice);
    const first = f.delivery.take('pause')!;
    f.delivery.settle(first.attemptId, { outcome: 'interrupted' });
    f.store.voice.away(f.sessionId);
    claim(f, 'a2', 'a');
    const retry = f.delivery.take('pause');
    expect(retry).toBeDefined();
    f.delivery.settle(retry!.attemptId, { outcome: 'ended' });
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});

test('resuming after a hangup fences the attempt of the earlier call', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    const { message } = f.messages.notify(notice);
    const earlier = f.delivery.take('pause')!;
    f.delivery.settle(earlier.attemptId, { outcome: 'interrupted', interruptionReason: 'manual' });
    expect(f.delivery.take('pause')).toBeUndefined();
    f.delivery.defer(message.id);
    f.store.voice.endCall(f.sessionId);
    claim(f, 'b');
    expect(f.delivery.take('pause')).toBeUndefined();
    expect(f.delivery.resume()).toEqual({ scheduled: 1 });
    expect(f.messages.get(message.id).details).toMatchObject({
      callId: 'call-b',
      resumedAfter: earlier.attemptId,
    });
    // The manual stop of the earlier call no longer blocks. Its late receipt changes nothing.
    f.delivery.settle(earlier.attemptId, { outcome: 'ended' });
    expect(f.messages.get(message.id).message.state).toBe('queued');
    const now = f.delivery.take('pause');
    expect(now).toBeDefined();
    expect(now!.attemptId).not.toBe(earlier.attemptId);
  } finally {
    f.close();
  }
});

test('a late receipt of an earlier provider connection does not reopen an accepted question', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    const { message } = f.messages.ask({
      sender: 'worker',
      question: 'Continue?',
      idempotency_key: 'late',
    });
    const earlier = f.delivery.take('pause')!;
    // The model took the question on the next provider connection.
    f.store.connect(f.sessionId, 'provider');
    f.messages.save(f.messages.get(message.id), 'accepted');
    f.delivery.settle(earlier.attemptId, { outcome: 'ended' });
    expect(f.messages.get(message.id).message.state).toBe('accepted');
    expect(f.messages.get(message.id).attempts).toMatchObject([{ state: 'interrupted' }]);
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});

test('a late acceptance of an attempt from before a resume does not mark the message read', () => {
  const f = messagesFixture();
  try {
    claim(f, 'a');
    const { message } = f.messages.notify(notice);
    const earlier = f.delivery.take('pause')!;
    f.delivery.defer(message.id);
    expect(f.delivery.resume()).toEqual({ scheduled: 1 });
    f.delivery.settle(earlier.attemptId, { outcome: 'accepted' });
    expect(read(f, message.id)).not.toBe('read');
  } finally {
    f.close();
  }
});

test('a result that arrives for call A after the switch to call B stays with A', () => {
  const f = messagesFixture();
  const other = f.store.create('/other').id;
  const there = new Messages({ ...f.messages.ports, sessionId: other });
  const delivery = new MessageDelivery(there);
  try {
    claim(f, 'a');
    f.store.voice.endCall(f.sessionId);
    claim(f, 'b', undefined, other);
    const { message } = f.messages.notify({ ...notice, text: 'Result for A' });
    expect(delivery.take('pause')).toBeUndefined();
    expect(there.list()).toHaveLength(0);
    expect(f.messages.get(message.id).message.state).toBe('queued');
    expect(f.messages.get(message.id).attempts).toHaveLength(0);
    // Coming back to A starts its next call, which may take the waiting result once.
    claim(f, 'c');
    const item = f.delivery.take('pause');
    expect(item?.envelope.text).toContain('Result for A');
    f.delivery.settle(item!.attemptId, { outcome: 'accepted' });
    f.delivery.settle(item!.attemptId, { outcome: 'ended' });
    f.store.voice.endCall(f.sessionId);
    claim(f, 'd');
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    delivery.close();
    there.close();
    f.close();
  }
});

test('a message that waited for the next call is stale for every later call', () => {
  const f = messagesFixture();
  f.messages.ports.betweenCallMessagesSpoken = () => false;
  try {
    claim(f, 'a');
    f.store.voice.endCall(f.sessionId);
    f.messages.notify(notice);
    claim(f, 'b');
    expect(f.delivery.take('pause')).toBeUndefined();
    f.store.voice.endCall(f.sessionId);
    f.messages.ports.betweenCallMessagesSpoken = () => true;
    claim(f, 'c');
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});
