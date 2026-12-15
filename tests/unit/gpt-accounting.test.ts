import { expect, test } from 'bun:test';
import { observeDelegation, lateAccounting } from '../../packages/live/src/gpt-accounting';
import { delegatedUsage } from '../../packages/server/src/bootstrap/live-usage';
import { usageReport } from '@ovh/core';
import { harness } from './helpers';

test.each([false, true])(
  'terminal Responses receipts update one record when preliminary usage is %s',
  (partial) => {
    const { store, db } = harness();
    try {
      const session = store.create('/fixture').id;
      const observe = observeDelegation(delegatedUsage(store, session, 'gpt-live'));
      const packet = (type: string, response: object) => ({
        type: 'response.event',
        delegation_id: 'fixture-delegation',
        event: { type, response: { id: 'response-fixture', ...response } },
      });
      const read = () =>
        usageReport(db, {
          from: '2026-12-10T12:00:00.000Z',
          until: '2027-01-01T00:00:00.000Z',
          offset: 0,
        });
      observe(
        packet(
          'response.created',
          partial
            ? {
                model: 'fixture',
                usage: { input_tokens: 7, output_tokens: 0 },
              }
            : {},
        ),
        1,
      );
      expect(read().evidence[0]).toMatchObject({ gap: 'model_usage_unconfirmed' });
      expect(read().evidence[0]).not.toHaveProperty('inputTokens');
      const terminal = packet('response.completed', {
        model: 'fixture',
        usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
        created_at: Date.parse('2026-12-10T12:00:01.000Z') / 1000,
      });
      observe(terminal, 1);
      observe(terminal, 1);
      observe(packet('response.completed', {}), 1);
      expect(read().evidence).toMatchObject([
        {
          requests: 1,
          model: 'fixture',
          inputTokens: 7,
          outputTokens: 9,
          totalTokens: 16,
          time: '2026-12-10T12:00:01.000Z',
        },
      ]);
    } finally {
      store.close();
    }
  },
);

test('late accounting fences usage by generation and ignores client and local function events', () => {
  const receipts: unknown[] = [];
  const usage: unknown[] = [];
  const observe = observeDelegation((event) => receipts.push(event));
  const receive = lateAccounting(7, observe, (event) => usage.push(event));
  receive('{bad JSON');
  receive(
    JSON.stringify({
      type: 'session.delegation.created',
      delegation: { id: 'client', target: 'client' },
    }),
  );
  receive(
    JSON.stringify({ type: 'response.event', event: { type: 'response.completed', response: {} } }),
  );
  const hosted = (type: string) =>
    receive(
      JSON.stringify({
        type: 'response.event',
        event: {
          type: 'response.output_item.done',
          item: { id: 'fixture-tool', type },
        },
      }),
    );
  hosted('function_call');
  hosted('web_search_call');
  receive(
    JSON.stringify({ type: 'session.usage.updated', event_id: 'update', usage: { seconds: 4 } }),
  );
  receive(JSON.stringify({ type: 'session.closed', usage: { seconds: 7 } }));
  expect(receipts).toEqual([
    { providerGen: 7, id: 'fixture-tool', source: 'tool', model: 'web_search' },
  ]);
  expect(usage).toMatchObject([
    { providerGen: 7, seconds: 4, evidenceId: 'update' },
    { providerGen: 7, seconds: 7, final: true },
  ]);
});
