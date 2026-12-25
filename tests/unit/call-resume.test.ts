import { afterEach, expect, test } from 'bun:test';
import { callResume } from '../../apps/web/platform/call-resume';

const saved = { storage: globalThis.sessionStorage, performance: globalThis.performance };
function stub(navigation: string | undefined) {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    },
  });
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: { getEntriesByType: () => (navigation ? [{ type: navigation }] : []) },
  });
  return map;
}
afterEach(() => {
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: saved.storage });
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: saved.performance,
  });
});

test('only a reload gives the token back', () => {
  const map = stub('reload');
  callResume.write('token');
  expect(callResume.read()).toBe('token');
  expect(map.size).toBe(1);
});
test('any other load discards the token', () => {
  for (const type of ['navigate', 'back_forward', undefined]) {
    const map = stub(type);
    callResume.write('token');
    expect(callResume.read()).toBeUndefined();
    expect(map.size).toBe(0);
  }
});
test('writing nothing removes it, and broken storage never throws', () => {
  const map = stub('reload');
  callResume.write('token');
  callResume.write(undefined);
  expect(map.size).toBe(0);
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      throw new Error('blocked');
    },
  });
  expect(() => callResume.write('x')).not.toThrow();
  expect(callResume.read()).toBeUndefined();
});
