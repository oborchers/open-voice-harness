import { expect, test } from 'bun:test';
import { gptLiveCapabilities } from '@ovh/live';
import { fixture } from './relay-fixture';

test('audible output holds the call open, quiet closes it and speech wakes it', () => {
  const f = fixture(
    { idle: { policy: 'auto', closeAfterSeconds: 15 } },
    undefined,
    gptLiveCapabilities,
  );
  const c = f.client();
  const presence = () => f.relay.voiceStatus;
  expect(presence()).toEqual({ active: false, state: 'inactive' });
  f.hello(c);
  const attached = presence();
  expect(attached).toEqual({ active: true, state: 'ready', since: f.time.clock.now() });
  f.output();
  f.time.advance(20_000);
  expect(f.live.accepts(1)).toBe(true);
  f.output(false);
  f.time.advance(20_000);
  expect(f.live.accepts(1)).toBe(false);
  expect(c.closes).toBe(0);
  expect(c.controls().at(-1)).toMatchObject({
    type: 'connection',
    reason: 'power',
    power: 'closed',
    providerGen: 1,
  });
  expect(f.store.events(0).some((event) => event.type === 'idle.closed')).toBe(true);
  expect(presence()).toEqual({ ...attached, state: 'idle' });
  f.relay.receive(c.link, JSON.stringify({ type: 'power', state: 'wake', ...f.generations() }));
  expect(f.inputs).toHaveLength(2);
  expect(f.store.events(0).some((event) => event.type === 'idle.waking')).toBe(true);
  expect(f.store.events(0).some((event) => event.type === 'idle.active')).toBe(true);
  f.relay.detach(c.link);
  expect(f.state().state).toBe('client_away');
  expect(presence()).toEqual({ active: false, state: 'inactive' });
  f.time.advance(50);
  f.hello(f.client(), {
    resumeToken: c.controls().find((frame) => frame.type === 'welcome')?.resumeToken,
  });
  expect(presence()).toEqual({ active: true, state: 'ready', since: f.time.clock.now() });
  f.done();
});
