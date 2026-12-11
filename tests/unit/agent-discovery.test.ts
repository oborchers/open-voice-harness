import { expect, test } from 'bun:test';
import { discoveringMcp } from '@ovh/agents';

test('external MCP calls discover each server once before invocation and share concurrent discovery', async () => {
  const order: string[] = [];
  let release: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const call = discoveringMcp({
    discover: (server) => {
      order.push('discover:' + server);
      return ready;
    },
    invoke: (name) => {
      order.push(name);
      return Promise.resolve({ state: 'accepted' });
    },
  });
  const first = call.invoke('mcp__server__submit', {}),
    second = call.invoke('mcp__server__status', {});
  await Promise.resolve();
  expect(order).toEqual(['discover:server']);
  release();
  await Promise.all([first, second]);
  await call.invoke('mcp__server__result', {});
  expect(order).toEqual([
    'discover:server',
    'mcp__server__submit',
    'mcp__server__status',
    'mcp__server__result',
  ]);
});
test('failed discovery never invokes a tool and a later explicit request can rediscover', async () => {
  let discoveries = 0,
    invocations = 0;
  const call = discoveringMcp({
    discover: () => {
      discoveries++;
      return Promise.reject(new Error('Login required'));
    },
    invoke: () => {
      invocations++;
      return Promise.resolve(null);
    },
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await Promise.allSettled([call.invoke('mcp__server__submit', {})]);
    expect(result[0]?.status).toBe('rejected');
  }
  expect(discoveries).toBe(2);
  expect(invocations).toBe(0);
  for (const name of ['plain', 'mcp__server', 'mcp____tool', 'mcp__server__'])
    expect(call.invoke(name, {})).rejects.toThrow('qualified');
});
test('configured server names disambiguate separators and clients without discovery retain invocation compatibility', async () => {
  const discovered: string[] = [];
  const call = discoveringMcp(
    {
      discover: (server) => {
        discovered.push(server);
        return Promise.resolve();
      },
      invoke: () => Promise.resolve(null),
    },
    ['long', 'long__server'],
  );
  await call.invoke('mcp__long__server__submit', {});
  expect(discovered).toEqual(['long__server']);
  const plain = discoveringMcp({ invoke: (name) => Promise.resolve(name) });
  expect(await plain.invoke('legacy-operation', {})).toBe('legacy-operation');
});
