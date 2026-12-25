/** What keeps one call alive over lost welcomes and a provider that lost the browser. */
import { expect, test } from 'bun:test';
import { fixture } from './relay-fixture';

type Fixture = ReturnType<typeof fixture>;
type Client = ReturnType<Fixture['client']>;

const tokenOf = (c: Client) => c.controls().find(({ type }) => type === 'welcome')?.resumeToken;
const refused = (c: Client) => c.controls().some(({ reason }) => reason === 'resume_unavailable');

/** A browser that drops the old link and asks to resume with this token. */
function returns(f: Fixture, previous: Client, resumeToken: string | undefined): Client {
  f.relay.detach(previous.link);
  const next = f.client('operator');
  f.hello(next, { resumeToken, capabilities: ['resume-only'] });
  return next;
}

/** Any message after the welcome shows that the browser has it. */
function speaks(f: Fixture, c: Client): void {
  const { clientGen, providerGen } = f.state();
  f.relay.receive(
    c.link,
    JSON.stringify({ type: 'keep_call', clientGen, providerGen, playbackEpoch: 0 }),
  );
}

function hangUpByProvider(f: Fixture): void {
  f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'remote_hangup' });
}

function start(profile: Parameters<typeof fixture>[0] = {}) {
  const f = fixture(profile);
  const a = f.client('operator');
  f.hello(a);
  return { f, a, token: tokenOf(a) };
}

test('the confirmed resume token holds until the browser shows it has the next one', () => {
  const { f, a, token } = start();
  speaks(f, a);
  const lost = returns(f, a, token);
  const again = returns(f, lost, token);
  const third = returns(f, again, token);
  expect(refused(third)).toBe(false);
  speaks(f, third);
  expect(refused(returns(f, third, token))).toBe(true);
  f.done();
});

test('a welcome that arrived without a later message still resumes the call', () => {
  const { f, a, token } = start();
  speaks(f, a);
  const b = returns(f, a, token);
  const c = returns(f, b, tokenOf(b));
  expect(refused(c)).toBe(false);
  // Presenting the second token confirmed it, so the first one is spent.
  expect(refused(returns(f, c, token))).toBe(true);
  f.done();
});

test('no resume token is valid after a hangup', () => {
  const { f, a, token } = start();
  speaks(f, a);
  const b = returns(f, a, token);
  const pending = tokenOf(b);
  f.relay.receive(b.link, JSON.stringify({ type: 'finish' }));
  for (const resumeToken of [token, pending])
    expect(refused(returns(f, b, resumeToken))).toBe(true);
  f.done();
});

test('a provider that lost the browser is replaced while the browser is attached', () => {
  const { f, a } = start();
  hangUpByProvider(f);
  expect(f.relay.callActive).toBe(true);
  expect(a.controls().some(({ reason }) => reason === 'reconnecting')).toBe(true);
  f.time.advance(30_000);
  expect(f.inputs).toHaveLength(2);
  expect(f.live.accepts(f.state().providerGen)).toBe(true);
  f.done();
});

test('without a browser the call waits after a provider hangup and opens nothing', () => {
  const { f, a, token } = start();
  const callId = f.relay.callId();
  f.relay.detach(a.link);
  hangUpByProvider(f);
  f.time.advance(120_000);
  expect(f.relay.callActive).toBe(true);
  expect(f.inputs).toHaveLength(1);
  const b = f.client('operator');
  f.hello(b, { resumeToken: token, capabilities: ['resume-only'] });
  expect(refused(b)).toBe(false);
  expect(f.inputs).toHaveLength(2);
  expect(f.relay.callId()).toBe(callId);
  f.done();
});

test('the idle limit ends a call that waits for its browser', () => {
  const { f, a, token } = start({ idle: { safetyCloseAfterSeconds: 60 } });
  f.relay.detach(a.link);
  hangUpByProvider(f);
  f.time.advance(61_000);
  expect(f.relay.callActive).toBe(false);
  const b = f.client('operator');
  f.hello(b, { resumeToken: token, capabilities: ['resume-only'] });
  expect(b.controls().some(({ type }) => type === 'welcome')).toBe(false);
  expect(f.inputs).toHaveLength(1);
  f.done();
});

test('provider hangups stop reconnecting at the recovery limit', () => {
  const { f } = start({ recovery: { maxRenewals: 2 } });
  for (let drop = 0; drop < 6; drop++) {
    hangUpByProvider(f);
    f.time.advance(31_000);
  }
  expect(f.relay.callActive).toBe(false);
  expect(f.inputs).toHaveLength(3);
  f.done();
});

test('a hangup the model asked for stays final when the provider drops the browser', () => {
  const { f } = start();
  f.relay.controlCall('hang_up', true);
  hangUpByProvider(f);
  f.time.advance(30_000);
  expect(f.relay.callActive).toBe(false);
  f.done();
});
