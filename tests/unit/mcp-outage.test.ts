import { expect, mock, test } from 'bun:test';
import { McpOutages, neverSent } from '../../packages/tools/src/mcp-outage';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const outages = new McpOutages({
    now: () => Date.parse(time.clock.now()),
    scheduler: time.scheduler,
  });
  const check = mock(() => Promise.resolve());
  const advance = async (ms: number) => {
    time.advance(ms);
    await Bun.sleep(0);
  };
  return { outages, check, advance };
}

test.each([
  ['ECONNREFUSED', true],
  ['ENOTFOUND', true],
  ['EPROTO', true],
  ['CERT_HAS_EXPIRED', true],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', true],
  ['ERR_TLS_CERT_ALTNAME_INVALID', true],
  ['ECONNRESET', false],
  ['ETIMEDOUT', false],
])('a fetch failure with %s proves nothing was sent: %p', (code, expected) => {
  expect(neverSent(Object.assign(new TypeError(), { code }))).toBe(expected);
  expect(neverSent(new Error('outer', { cause: { code } }))).toBe(expected);
});

test('message texts and missing errors prove nothing', () => {
  expect(neverSent(new Error('ECONNREFUSED'))).toBe(false);
  expect(neverSent(undefined)).toBe(false);
});

test('attempts are held for five seconds after each failure', async () => {
  const f = fixture();
  expect(f.outages.held('notes')).toBe(false);
  f.outages.lost('notes', f.check);
  expect(f.outages.held('notes')).toBe(true);
  await f.advance(5000);
  expect(f.outages.held('notes')).toBe(false);
  expect(f.outages.down('notes')).toBe(true);
  expect(f.check).not.toHaveBeenCalled();
});

test('a watcher has the server checked less and less often until it answers', async () => {
  const f = fixture();
  const returned = mock((_server: string) => {});
  const unwatch = f.outages.watch(returned);
  f.outages.lost('notes', f.check);
  for (const [delay, checks] of [
    [5000, 1],
    [10000, 2],
    [20000, 3],
    [30000, 4],
    [30000, 5],
  ] as const) {
    await f.advance(delay - 1);
    expect(f.check).toHaveBeenCalledTimes(checks - 1);
    await f.advance(1);
    expect(f.check).toHaveBeenCalledTimes(checks);
  }
  expect(f.outages.reached('notes')).toBe(true);
  expect(f.outages.reached('notes')).toBe(false);
  expect(returned.mock.calls).toEqual([['notes']]);
  await f.advance(60000);
  expect(f.check).toHaveBeenCalledTimes(5);
  unwatch();
});

test('checks stop with the last watcher and start again with the next', async () => {
  const f = fixture();
  f.outages.lost('notes', f.check);
  const first = f.outages.watch(() => {});
  const second = f.outages.watch(() => {});
  first();
  await f.advance(5000);
  expect(f.check).toHaveBeenCalledTimes(1);
  second();
  await f.advance(60000);
  expect(f.check).toHaveBeenCalledTimes(1);
  f.outages.watch(() => {});
  await f.advance(5000);
  expect(f.check).toHaveBeenCalledTimes(2);
  expect(f.outages.forget('notes')).toBe(true);
  await f.advance(60000);
  expect(f.check).toHaveBeenCalledTimes(2);
});
