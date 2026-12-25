import { expect, test } from 'bun:test';
import type { AgentChannelEvents, AgentLaunch, AgentProcess } from '@ovh/core/contracts';
import { readAcpOptions } from '../../packages/agents/src/acp-options';

interface Call {
  id?: number;
  method: string;
}

/** An in-memory agent. A method without an answer stays silent. */
function agent(answers: Record<string, unknown>, before: Record<string, unknown[]> = {}) {
  const calls: string[] = [];
  const replies: unknown[] = [];
  let closed = false;
  const process: AgentProcess = {
    open(_launch: AgentLaunch, events: AgentChannelEvents) {
      return Promise.resolve({
        send(line: string) {
          const { id, method } = JSON.parse(line) as Call;
          if (!method) return void replies.push(id);
          calls.push(method);
          for (const message of before[method] ?? [])
            queueMicrotask(() =>
              events.line(typeof message === 'string' ? message : JSON.stringify(message)),
            );
          if (id !== undefined && Object.hasOwn(answers, method))
            queueMicrotask(() =>
              events.line(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method] })),
            );
        },
        close() {
          closed = true;
        },
      });
    },
  };
  const scheduler = {
    after(ms: number, run: () => void) {
      const timer = setTimeout(run, Math.min(ms, 20));
      return () => clearTimeout(timer);
    },
  };
  return { calls, replies, ports: { process, scheduler }, closed: () => closed };
}

const launch = { cwd: '/fixture', mcpServers: [] } as unknown as AgentLaunch;
const initialize = { protocolVersion: 1, agentCapabilities: {} };

test('an agent that cannot delete sessions is only closed', async () => {
  const peer = agent({
    initialize,
    'session/new': {
      sessionId: 'one',
      models: { availableModels: [{ modelId: 'm', name: 'Model' }] },
    },
  });
  const read = await readAcpOptions(peer.ports, launch, 'absent', new AbortController().signal);
  expect(read).toEqual({ models: [{ value: 'm', name: 'Model' }], efforts: [] });
  expect(peer.calls).toEqual(['initialize', 'session/new']);
  expect(peer.closed()).toBe(true);
});

const update = (sessionId: string, models: string[]) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: {
    sessionId,
    update: {
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          currentValue: models[0],
          options: models.map((value) => ({ value, name: value })),
        },
      ],
    },
  },
});

test('the list an agent pushes later counts, and its requests are refused', async () => {
  const full = Array.from({ length: 25 }, (_, at) => `m${at}`);
  const peer = agent(
    { initialize, 'session/new': { sessionId: 'one' } },
    {
      'session/new': [
        { jsonrpc: '2.0', id: 'ask', method: 'session/request_permission', params: {} },
      ],
    },
  );
  const read = await readAcpOptions(
    peer.ports,
    { ...launch, startTimeoutMs: 1000 },
    undefined,
    new AbortController().signal,
  );
  expect(read.models).toEqual([]);
  expect(peer.replies).toEqual(['ask']);
  const pushing = agent(
    { initialize, 'session/new': { sessionId: '' } },
    { 'session/new': [update('other', ['x']), update('', full)] },
  );
  const listed = await readAcpOptions(
    pushing.ports,
    launch,
    undefined,
    new AbortController().signal,
  );
  expect(listed.models.map(({ value }) => value)).toEqual(full);
});

test('a line that is no protocol message ends the read', async () => {
  const peer = agent({}, { initialize: ['not json'] });
  const read = readAcpOptions(peer.ports, launch, undefined, new AbortController().signal);
  expect(
    await read.then(
      () => 'listed',
      () => 'failed',
    ),
  ).toBe('failed');
  expect(peer.closed()).toBe(true);
});

test('another protocol revision opens no session', async () => {
  const peer = agent({ initialize: { protocolVersion: 2 } });
  const read = readAcpOptions(peer.ports, launch, undefined, new AbortController().signal);
  expect(await read.catch((error: Error) => error.message)).toBe('Unsupported ACP revision');
  expect(peer.calls).toEqual(['initialize']);
  expect(peer.closed()).toBe(true);
});

test('a reader that already left ends a silent start at once', async () => {
  const peer = agent({});
  const left = new AbortController();
  left.abort();
  const read = readAcpOptions(peer.ports, launch, undefined, left.signal);
  expect(
    await read.then(
      () => 'listed',
      () => 'abandoned',
    ),
  ).toBe('abandoned');
  expect(peer.closed()).toBe(true);
});
