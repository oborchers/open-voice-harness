import { expect, test } from 'bun:test';
import { AgentRpc } from '../../packages/agents/src/rpc';
import { timers } from './agent-helper';

test('RPC correlates errors, empty results and unknown messages and rejects disconnected sends', async () => {
  const timer = timers();
  const incoming: unknown[] = [];
  const rpc = new AgentRpc((...args) => {
    incoming.push(args);
  }, timer.scheduler);
  expect(rpc.request('disconnected', {})).rejects.toThrow('disconnected');
  rpc.connect({ send: () => {}, close: () => {} });
  const response = rpc.request('operation', {});
  rpc.receive('{"id":2,"error":{"code":1}}');
  expect(response).rejects.toThrow('ACP request failed');
  const empty = rpc.request('operation', {});
  rpc.receive('{"id":3}');
  expect(await empty).toBeNull();
  rpc.receive('{"id":"unknown"}');
  rpc.receive('{"id":999}');
  rpc.receive('{"method":"request"}');
  expect(incoming).toHaveLength(1);
  rpc.connect({
    send: () => {
      throw new Error('RPC failed');
    },
    close: () => {},
  });
  expect(rpc.request('fail', {})).rejects.toThrow('RPC failed');
  rpc.close();
  rpc.close();
});
