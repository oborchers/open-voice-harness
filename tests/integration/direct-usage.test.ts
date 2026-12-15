import { expect, test } from 'bun:test';
import { readUsage } from '@ovh/server';
import { client, geminiPeer } from './live-tool-helper';
import { startTestRuntime as start } from '../fixtures/runtime';
import { workspace, cleanup } from './mcp-helpers';

test.each(['gemini-4-live', 'gemini-fixture-custom'])(
  'Gemini reports only observed usage and applies estimates only to the priced model: %s',
  async (model) => {
    const options = workspace(`
[profile]
prompt="Test profile"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="${model}"
transport="websocket"
`);
    const callbacks: (() => void)[] = [];
    const peer = geminiPeer();
    const from = new Date().toISOString();
    const runtime = start(options, { liveSockets: peer.factory });
    const window = { from, until: new Date(Date.now() + 60_000).toISOString(), offset: 0 };
    const coverageSince = readUsage(options, window).coverageSince;
    if (!coverageSince) throw new Error('Expected usage collection to be enabled');
    const range = { ...window, from: coverageSince };
    try {
      expect(readUsage(options, range).complete).toBe(true);
      await client(runtime.url, callbacks);
      peer.emit({ usageMetadata: {} });
      const missing = readUsage(options, range);
      expect(missing.complete).toBe(false);
      expect(missing.evidence).toHaveLength(1);
      expect(missing.evidence[0]).toMatchObject({
        gap: 'final_connection_usage_unconfirmed',
        model,
      });
      expect(missing.evidence[0]).not.toHaveProperty('usd');
      expect(missing.evidence[0]).not.toHaveProperty('inputTokens');
      peer.emit({ usageMetadata: { promptTokenCount: 100, responseTokenCount: 20 } });
      const measured = readUsage(options, range);
      expect(measured.evidence).toHaveLength(2);
      const sample = measured.evidence.find(({ inputTokens }) => inputTokens === 100);
      expect(sample).toMatchObject({ outputTokens: 20 });
      if (model === 'gemini-4-live') {
        expect(sample?.usd).toBeCloseTo(0.00054, 9);
        expect(sample?.estimated).toBe(true);
      } else {
        expect(sample).not.toHaveProperty('usd');
        expect(sample).not.toHaveProperty('priceVersion');
        expect(measured.totals[0]?.missing).toHaveProperty('amount_unavailable', 1);
      }
    } finally {
      callbacks.forEach((close) => close());
      runtime.close();
      cleanup
        .splice(0)
        .reverse()
        .forEach((close) => close());
    }
  },
);

test('a late final voice receipt keeps its original generation and reasoning remains separate after restart', async () => {
  const options = workspace(`
[profile]
prompt="Test profile"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
transport="websocket"
`);
  const callbacks: (() => void)[] = [];
  const connections: import('@ovh/core/contracts').LiveSocketEvents[] = [];
  const ports: NonNullable<Parameters<typeof start>[1]> = {
    liveSockets: {
      open(events) {
        connections.push(events);
        queueMicrotask(() => events.open());
        return {
          close() {},
          send(raw) {
            if ((JSON.parse(raw) as { type?: string }).type === 'session.start') {
              queueMicrotask(() => events.message('{"type":"session.started","session":{}}'));
            }
            return true;
          },
        };
      },
    },
  };
  let runtime = start(options, ports);
  const window = {
    from: new Date(Date.now() - 60_000).toISOString(),
    until: new Date(Date.now() + 60_000).toISOString(),
    offset: 0,
  };
  const emit = (index: number, event: object) => connections[index]!.message(JSON.stringify(event));
  const reasoning = (type: string, response: object) =>
    emit(0, {
      type: 'response.event',
      delegation_id: 'fixture-delegation',
      event: { type, response },
    });
  try {
    const first = await client(runtime.url, callbacks);
    emit(0, {
      type: 'session.delegation.created',
      delegation: { id: 'fixture-delegation', target: 'responses' },
    });
    reasoning('response.created', { id: 'fixture-response', model: 'gpt-6-luna' });
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    const second = await client(runtime.url, callbacks);
    const final = { type: 'session.closed', event_id: 'closed-first', usage: { seconds: 120 } };
    emit(0, final);
    emit(0, final);
    reasoning('response.completed', {
      id: 'fixture-response',
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    reasoning('response.completed', {
      id: 'fixture-response',
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    emit(1, { type: 'session.usage.updated', event_id: 'sample-new', usage: { seconds: 360 } });
    second.ws.send(JSON.stringify({ type: 'finish' }));
    await second.closed;
    emit(1, { type: 'session.closed', event_id: 'closed-new', usage: { seconds: 360 } });
    const usage = readUsage(options, window);
    expect(usage.knownUsd).toBeCloseTo(0.4);
    expect(
      usage.evidence.filter(({ usd }) => usd !== undefined).map(({ providerGen }) => providerGen),
    ).toEqual([1, 2]);
    expect(
      usage.totals.find(({ source, model }) => source === 'reasoning' && model === 'gpt-6-luna'),
    ).toMatchObject({
      requests: 1,
      inputTokens: 7,
      outputTokens: 9,
      missing: { amount_unavailable: 1 },
    });
    runtime.close();
    runtime = start(options, ports);
    expect(readUsage(options, window)).toEqual(usage);
  } finally {
    callbacks.forEach((close) => close());
    runtime.close();
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});
