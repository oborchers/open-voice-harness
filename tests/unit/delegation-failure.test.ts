import { expect, test } from 'bun:test';
import type { LiveAdapter, RuntimeConfig } from '@ovh/core/contracts';
import { DelegationFailures } from '../../packages/server/src/bootstrap/delegation-failure';
import { harness } from './helpers';

function fixture() {
  const { store } = harness();
  const session = store.resume('/test');
  const injected: { text: string; mode: string }[] = [];
  const live = {
    inject: (input: string | { text: string }, mode: string) => {
      injected.push({ text: typeof input === 'string' ? input : input.text, mode });
      return true;
    },
  } as unknown as LiveAdapter;
  const failures = new DelegationFailures({ store, sessionId: session.id, live });
  const say = (role: 'user' | 'assistant', text: string) =>
    store.transcript(session.id, { role, text, origin: 'voice', hearing: 'received' });
  const report = (id: string, language?: string) => {
    injected.length = 0;
    failures.failed(
      id,
      {
        ...(language ? { language } : {}),
        strings: { delegation_rate_limited: 'still open', delegation_rate_limited_de: 'offen' },
      } as unknown as RuntimeConfig['profile'],
      '2026-12-22T00:00:00.000Z',
    );
    return injected.map(({ text, mode }) =>
      mode === 'spoken' ? text : (JSON.parse(text) as { openRequest: string }).openRequest,
    );
  };
  return { failures, say, report, store };
}

test('a failed delegation names what was asked when it started, in the profile language', () => {
  const { failures, say, report, store } = fixture();
  expect(report('none')).toEqual(['', 'still open']);
  say('user', 'Send the synthetic note');
  failures.seen('first');
  say('assistant', 'One moment.');
  say('user', 'And the synthetic weather');
  failures.seen('first');
  expect(report('first')).toEqual(['Send the synthetic note', 'still open']);
  expect(report('unseen', 'de-DE')).toEqual(['And the synthetic weather', 'offen']);
  failures.reset();
  expect(report('first', 'en')).toEqual(['And the synthetic weather', 'still open']);
  store.close();
});
