import { expect, test } from 'bun:test';
import { restMs, scrollRest } from '../../apps/web/state/scroll-rest';

function clock() {
  let pending: (() => void) | undefined;
  const rest = scrollRest((work, milliseconds) => {
    expect(milliseconds).toBe(restMs);
    pending = work;
    return () => {
      pending = undefined;
    };
  });
  let done = false;
  const wait = () => void rest.rest().then(() => (done = true));
  return {
    ...rest,
    wait,
    elapse: () => {
      const work = pending;
      pending = undefined;
      work?.();
    },
    rested: async () => {
      await Promise.resolve();
      return done;
    },
  };
}

test('an area that never moved is at rest', async () => {
  const area = clock();
  area.wait();
  expect(await area.rested()).toBe(true);
});

test('a moving area rests a moment after its last movement', async () => {
  const area = clock();
  area.moved();
  area.wait();
  area.moved();
  expect(await area.rested()).toBe(false);
  area.elapse();
  expect(await area.rested()).toBe(true);
});

test('a finger holds the area, and momentum after it has to end first', async () => {
  const area = clock();
  area.touch(true);
  area.wait();
  area.moved();
  area.elapse();
  expect(await area.rested()).toBe(false);
  area.touch(false);
  expect(await area.rested()).toBe(false);
  area.elapse();
  expect(await area.rested()).toBe(true);
});
