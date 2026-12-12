import { expect, test } from 'bun:test';
import { Messages, MessageDelivery, PendingInputs, StateAttention } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { fixture } from './relay-fixture';

for (const attempted of [false, true]) {
  test(`conversation start delivers only never attempted task notices, prior attempt=${attempted}`, () => {
    const attention: StateAttention = new StateAttention(() => ({
      count: f.store
        .records(f.state().id)
        .filter((record) => record.id.startsWith('task_') || record.id.startsWith('msg_')).length,
      summary: '',
    }));
    const f = fixture({}, attention);
    let serial = 100;
    const ids = { next: (prefix: string) => `${prefix}_${String(++serial).padStart(26, '0')}` };
    const ports = { store: f.store, sessionId: f.state().id, ...f.time, ids, attention };
    const inputs = new PendingInputs(ports);
    const messages = new Messages({ ...ports, inputs });
    const delivery = new MessageDelivery(messages);
    attention.bindDelivery(delivery);
    const taskId = parseId('task', ids.next('task'));
    f.store.putRecord({
      id: taskId,
      sessionId: ports.sessionId,
      conversationId: f.state().conversationId,
      state: 'completed',
      data: {
        finishedAt: f.time.clock.now(),
        noticePending: true,
        title: 'Readme',
        agent: 'worker',
        output: 'Full task result',
      },
    });
    if (attempted) {
      const attempt = delivery.take('pause')!;
      delivery.settle(attempt.attemptId, { outcome: 'interrupted' });
    }
    try {
      let c = f.client();
      f.hello(c, { newStart: true });
      f.time.advance(16000);
      const spoken = () => f.injected.filter((item) => item.mode === 'spoken');
      expect(spoken()).toHaveLength(attempted ? 0 : 1);
      if (!attempted)
        expect(JSON.parse((spoken()[0]!.text as { text: string }).text)).toEqual({
          taskId,
          agent: 'worker',
          title: 'Readme',
          state: 'completed',
        });
      f.relay.receive(c.link, JSON.stringify({ type: 'finish' }));
      c = f.client();
      f.hello(c, { newStart: true });
      f.time.advance(16000);
      expect(spoken()).toHaveLength(attempted ? 0 : 1);
      expect(messages.list()[0]!.attempts).toHaveLength(1);
      expect(f.store.record(taskId)?.data).toMatchObject({ output: 'Full task result' });
    } finally {
      delivery.close();
      messages.close();
      inputs.close();
      f.done();
    }
  });
}
