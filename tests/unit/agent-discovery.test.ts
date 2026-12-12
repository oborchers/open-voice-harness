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
  const first = call.invoke('server__submit', {}),
    second = call.invoke('server__status', {});
  await Promise.resolve();
  expect(order).toEqual(['discover:server']);
  release();
  await Promise.all([first, second]);
  await call.invoke('server__result', {});
  expect(order).toEqual(['discover:server', 'server__submit', 'server__status', 'server__result']);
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
    const result = await Promise.allSettled([call.invoke('server__submit', {})]);
    expect(result[0]?.status).toBe('rejected');
  }
  expect(discoveries).toBe(2);
  expect(invocations).toBe(0);
  for (const name of ['plain', 'server', 'server___tool', 'server__', 'mcp__server__submit'])
    expect(call.invoke(name, {})).rejects.toThrow('qualified');
});
test('clients without discovery receive their operation name directly', async () => {
  const client = discoveringMcp({ invoke: (name) => Promise.resolve(name) });
  expect(await client.invoke('operation', {})).toBe('operation');
});

test('a not-ready discovery is retried after explicit authorization instead of poisoning the server cache', async () => {
  let ready = false,
    invokes = 0,
    discoveries = 0;
  const client = discoveringMcp({
    discover: () => {
      discoveries++;
      return Promise.resolve({ status: ready ? 'ready' : 'needs auth' });
    },
    invoke: () => {
      invokes++;
      return Promise.resolve(null);
    },
  });
  const first = await Promise.allSettled([client.invoke('server__submit', {})]);
  expect(first[0]?.status).toBe('rejected');
  ready = true;
  await client.invoke('server__submit', {});
  expect(invokes).toBe(1);
  expect(discoveries).toBe(2);
});
