import { expect, test } from 'bun:test';
import { hour, minute, peer, remoteFixture } from './remote-mcp-fixture';

function setup() {
  const f = remoteFixture();
  f.tasks.start(f.messages, () => ({ kind: 'image', reference: 'none', mediaType: 'image/png' }));
  return f;
}
const gaps = (times: number[]) => times.slice(1).map((time, index) => time - times[index]!);
function done(f: ReturnType<typeof setup>) {
  f.tasks.close();
  f.close();
}

test('four hours without a change take a few dozen requests and no journal entry', async () => {
  const f = setup();
  try {
    f.add(1);
    const before = f.events();
    await f.run(4 * hour);
    const times = f.remote.requests.map(({ at }) => at);
    expect(times.length).toBeGreaterThan(50);
    expect(times.length).toBeLessThan(100);
    // As fast as before in the first two minutes, never more than five minutes apart later.
    expect(gaps(times.slice(0, 20))).toEqual(Array<number>(19).fill(5000));
    expect(Math.max(...gaps(times))).toBe(5 * minute);
    expect(f.events()).toBe(before);
    expect(f.state()).toMatchObject({ state: 'working', polls: times.length });
    expect(Date.parse(f.state()!.lastAnsweredAt!)).toBe(times.at(-1)!);

    f.remote.status = 'completed';
    await f.run(5 * minute);
    expect(f.state()?.state).toBe('completed');
    expect(f.store.messages(f.sessionId)).toHaveLength(1);
    expect(f.events()).toBeLessThan(before + 10);
  } finally {
    done(f);
  }
});

test('a result within the first two minutes waits at most two seconds', async () => {
  const f = setup();
  try {
    f.add(1, 1000);
    await f.run(110_000);
    f.remote.status = 'completed';
    await f.run(2000);
    expect(f.state()?.state).toBe('completed');
  } finally {
    done(f);
  }
});

test('a change of state makes the checks quick again', async () => {
  const f = setup();
  try {
    f.add(1);
    await f.run(hour);
    f.remote.status = 'input_required';
    while (f.state()?.state !== 'input_required') await f.run(1000);
    const asked = f.remote.requests.length;
    await f.run(minute);
    expect(f.remote.requests.length - asked).toBeGreaterThan(5);
  } finally {
    done(f);
  }
});

test('the longer interval of a server stays the lower bound', async () => {
  const f = setup();
  try {
    f.add(1, 10 * minute);
    await f.run(hour);
    expect(f.remote.requests).toHaveLength(6);
  } finally {
    done(f);
  }
});

test('a server that is away costs one entry, is asked less often and recovers', async () => {
  const f = setup();
  try {
    f.add(1);
    await f.run(minute);
    f.remote.status = 'unavailable';
    const before = f.events();
    await f.run(2 * hour);
    expect(f.events()).toBeLessThanOrEqual(before + 2);
    const times = f.remote.requests.map(({ at }) => at);
    expect(gaps(times).at(-1)).toBe(5 * minute);
    expect(times.length).toBeLessThan(80);

    f.remote.status = 'working';
    await f.run(5 * minute);
    expect(f.state()?.retries).toBeUndefined();
    expect(f.events()).toBeLessThanOrEqual(before + 4);
  } finally {
    done(f);
  }
});

test('a start of a call and a status question ask once right away', async () => {
  const f = setup();
  try {
    const id = f.add(1);
    await f.run(hour);
    for (const ask of [() => f.tasks.check(), () => f.tasks.detail(id, 0), () => f.tasks.list(0)]) {
      const asked = f.remote.requests.length;
      ask();
      await f.run(1);
      expect(f.remote.requests).toHaveLength(asked + 1);
    }
  } finally {
    done(f);
  }
});

test('a restart asks the due tasks spread over a few seconds', async () => {
  const first = setup();
  for (let index = 1; index <= 8; index++) first.add(index);
  await first.run(hour);
  first.tasks.close();
  first.time.advance(hour);
  const remote = peer();
  const f = remoteFixture(first, remote);
  try {
    f.tasks.start(f.messages, () => ({ kind: 'image', reference: 'none', mediaType: 'image/png' }));
    await f.run(10_000, 100);
    expect(remote.requests).toHaveLength(8);
    expect(new Set(remote.requests.map(({ at }) => at)).size).toBeGreaterThan(4);
  } finally {
    done(f);
  }
});
