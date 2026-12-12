import { expect, test } from 'bun:test';
import { runToolBatch } from '@ovh/agents';
import type { LiveTool } from '@ovh/core/contracts';

const call = (name: string) => ({ name, input: {} });
const tool = (name: string, effect?: LiveTool['effect']): LiveTool => ({
  name,
  description: name,
  parameters: {},
  ...(effect ? { effect } : {}),
});

test('catalogued reads overlap and return in their original order', async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const both = Promise.withResolvers<void>();
  const requests: string[] = [];
  const results = runToolBatch(
    [call('first'), call('second')],
    [tool('first', 'read'), tool('second', 'read')],
    ({ name }) => {
      requests.push(name);
      if (requests.length === 2) both.resolve();
      return name === 'first' ? first.promise : second.promise;
    },
  );
  await both.promise;
  expect(requests).toEqual(['first', 'second']);
  second.resolve('second result');
  first.resolve('first result');
  expect(await results).toEqual(['first result', 'second result']);
});

for (const effect of ['write', 'unknown', undefined] as const) {
  test(`a ${effect ?? 'missing'} effect class is a barrier between reads`, async () => {
    const entered = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
    const release = Array.from({ length: 3 }, () => Promise.withResolvers<string>());
    const requests: string[] = [];
    const results = runToolBatch(
      [call('before'), call('barrier'), call('after')],
      [tool('before', 'read'), tool('barrier', effect), tool('after', 'read')],
      ({ name }, index) => {
        requests.push(name);
        entered[index]!.resolve();
        return release[index]!.promise;
      },
    );
    await entered[0]!.promise;
    expect(requests).toEqual(['before']);
    release[0]!.resolve('first result');
    await entered[1]!.promise;
    expect(requests).toEqual(['before', 'barrier']);
    release[1]!.resolve('second result');
    await entered[2]!.promise;
    expect(requests).toEqual(['before', 'barrier', 'after']);
    release[2]!.resolve('third result');
    expect(await results).toEqual(['first result', 'second result', 'third result']);
  });
}
