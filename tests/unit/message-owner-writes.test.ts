import { expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Task } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';

// Pins what a question and a task notice leave behind: the records, and the number and order of
// the events. Who writes a record may change. None of this may.
type Fixture = ReturnType<typeof messagesFixture>;

function observe(f: Fixture) {
  const events: string[] = [];
  f.store.subscribe((event) => events.push([event.type, ...event.refs].join(' ')));
  const records = () =>
    (f.db.query('SELECT value FROM records ORDER BY rowid').all() as { value: string }[]).map(
      ({ value }) => JSON.parse(value) as unknown,
    );
  return { events, records };
}

test('a question stores the same records and events in the same order', () => {
  const f = messagesFixture();
  try {
    const seen = observe(f);
    f.messages.ask({
      question: 'Continue?',
      sender: 'worker',
      idempotency_key: 'ask',
      options: [{ id: 'yes', label: 'Yes' }],
      expires_in: 60,
    });
    expect(seen.events).toMatchInlineSnapshot(`
      [
        "record.changed msg_00000000000000000000000003",
        "inbox.changed",
        "conversation.transcript ses_00000000000000000000000001",
        "record.changed req_00000000000000000000000002",
        "inbox.changed",
        "record.changed req_00000000000000000000000002",
        "inbox.changed",
      ]
    `);
    expect(seen.records()).toMatchInlineSnapshot(`
      [
        {
          "data": {
            "createdAt": "2026-12-10T12:00:00.000Z",
            "expiresAt": "2026-12-10T12:01:00.000Z",
            "idempotency_key": "ask",
            "options": [
              {
                "id": "yes",
                "label": "Yes",
              },
            ],
            "principal": "local",
            "priority": "pause",
            "requestId": "req_00000000000000000000000002",
            "sender": "worker",
            "text": "Continue?",
            "type": "ask",
          },
          "id": "msg_00000000000000000000000003",
          "sessionId": "ses_00000000000000000000000001",
          "state": "queued",
        },
        {
          "data": {
            "answer": null,
            "callId": "",
            "forward_failed": false,
            "input": {
              "correlationId": "ask",
              "details": {
                "messageId": "msg_00000000000000000000000003",
              },
              "expiresAt": "2026-12-10T12:01:00.000Z",
              "kind": "input",
              "options": [
                {
                  "id": "yes",
                  "label": "Yes",
                },
              ],
              "question": "Continue?",
              "requestId": "req_00000000000000000000000002",
              "source": "worker",
            },
            "openedAt": 1,
          },
          "id": "req_00000000000000000000000002",
          "kind": "input",
          "sessionId": "ses_00000000000000000000000001",
          "state": "open",
        },
      ]
    `);
  } finally {
    f.close();
  }
});

function finishedTask(f: Fixture, changes: Partial<Task> = {}): Task {
  const task: Task = {
    id: parseId('task', 'task_00000000000000000000000099'),
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Write report',
      noticePending: true,
      finishedAt: f.time.clock.now(),
    },
    ...changes,
  };
  f.store.putRecord(task);
  return task;
}

test('a task notice stores the same records and events in the same order', () => {
  const f = messagesFixture();
  try {
    finishedTask(f);
    const seen = observe(f);
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.delivery.settle(item.attemptId, { outcome: 'ended' });
    expect(seen.events).toMatchInlineSnapshot(`
      [
        "record.changed msg_00000000000000000000000002",
        "conversation.transcript ses_00000000000000000000000001",
        "record.changed att_00000000000000000000000003",
        "external.input ses_00000000000000000000000001",
        "inbox.changed ses_00000000000000000000000001",
        "record.changed att_00000000000000000000000003",
        "record.changed att_00000000000000000000000003",
        "delivery.finished ses_00000000000000000000000001",
        "record.changed msg_00000000000000000000000002",
        "record.changed task_00000000000000000000000099",
      ]
    `);
    expect(seen.records()).toMatchInlineSnapshot(`
      [
        {
          "conversationId": "conv_00000000000000000000000001",
          "data": {
            "agent": "worker",
            "finishedAt": "2026-12-10T12:00:00.000Z",
            "noticePending": false,
            "title": "Write report",
          },
          "id": "task_00000000000000000000000099",
          "sessionId": "ses_00000000000000000000000001",
          "state": "completed",
        },
        {
          "data": {
            "createdAt": "2026-12-10T12:00:00.000Z",
            "originId": "task_00000000000000000000000099",
            "principal": "runtime",
            "priority": "pause",
            "sender": "agent",
            "text": "{"id":"task_00000000000000000000000099","sessionId":"ses_00000000000000000000000001","conversationId":"conv_00000000000000000000000001","state":"completed","data":{"agent":"worker","title":"Write report","noticePending":true,"finishedAt":"2026-12-10T12:00:00.000Z"}}",
            "type": "notify",
            "updatedAt": "2026-12-10T12:00:00.000Z",
          },
          "id": "msg_00000000000000000000000002",
          "sessionId": "ses_00000000000000000000000001",
          "state": "accepted",
        },
        {
          "data": {
            "accepted": true,
            "callId": "",
            "createdAt": "2026-12-10T12:00:00.000Z",
            "messageId": "msg_00000000000000000000000002",
            "playbackEpoch": 0,
            "providerGen": 0,
            "spoken": true,
          },
          "id": "att_00000000000000000000000003",
          "sessionId": "ses_00000000000000000000000001",
          "state": "accepted",
        },
      ]
    `);
  } finally {
    f.close();
  }
});

test('a notice of an earlier state does not confirm the newer state of its task', () => {
  const f = messagesFixture();
  try {
    const task = finishedTask(f, { state: 'unknown' });
    const item = f.delivery.take('pause')!;
    finishedTask(f);
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.delivery.settle(item.attemptId, { outcome: 'ended' });
    expect(f.store.record(task.id)).toMatchObject({
      state: 'completed',
      data: { noticePending: true },
    });
  } finally {
    f.close();
  }
});
